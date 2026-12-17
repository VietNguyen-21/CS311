import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";

export interface AuthUser {
  id: string;
  email: string | null;
}

export type AuthStatus = "disabled" | "loading" | "signed_out" | "signed_in";

export type MagicLinkOutcome = { ok: true } | { ok: false; message: string };
export type SignOutOutcome = { ok: true; remotelyRevoked: boolean } | { ok: false };

export interface SupabaseAuthState {
  enabled: boolean;
  status: AuthStatus;
  user: AuthUser | null;
  accessToken: string | null;
  getAccessToken: (userId: string) => Promise<string | null>;
  sendMagicLink: (email: string) => Promise<MagicLinkOutcome>;
  signOut: () => Promise<SignOutOutcome>;
}

interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function readSupabaseConfig(): SupabaseEnvConfig | null {
  const url = String(import.meta.env.VITE_SUPABASE_URL ?? "").trim();
  const anonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY ?? "").trim();
  if (!url || !anonKey) {
    return null;
  }
  try {
    const parsed = new URL(url);
    const allowedProtocol =
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" && LOCAL_HOSTS.has(parsed.hostname));
    if (!allowedProtocol || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
  } catch {
    return null;
  }
  return { url, anonKey };
}

let cachedClientPromise: Promise<SupabaseClient> | null = null;
let cachedConfigKey = "";

export function isSupabaseAuthConfigured(): boolean {
  return readSupabaseConfig() !== null;
}

async function getSupabaseClient(): Promise<SupabaseClient | null> {
  const config = readSupabaseConfig();
  if (!config) {
    return null;
  }
  const key = `${config.url}\n${config.anonKey}`;
  if (cachedClientPromise && cachedConfigKey === key) {
    return cachedClientPromise;
  }
  cachedConfigKey = key;
  cachedClientPromise = import("@supabase/supabase-js").then(({ createClient }) =>
    createClient(config.url, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    }),
  );
  return cachedClientPromise;
}

function mapMagicLinkError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("rate limit") || lower.includes("too many")) {
    return "Bạn vừa yêu cầu liên kết đăng nhập gần đây. Vui lòng chờ ít phút rồi thử lại.";
  }
  if (lower.includes("invalid email") || lower.includes("unable to validate email")) {
    return "Địa chỉ email không hợp lệ. Vui lòng kiểm tra lại.";
  }
  if (lower.includes("network") || lower.includes("fetch")) {
    return "Không thể kết nối tới dịch vụ xác thực. Vui lòng kiểm tra mạng và thử lại.";
  }
  return "Không thể gửi liên kết đăng nhập. Vui lòng thử lại sau.";
}

function extractSessionState(session: Session | null): {
  user: AuthUser | null;
  accessToken: string | null;
} {
  if (!session?.user?.id || !session.access_token) {
    return { user: null, accessToken: null };
  }
  return {
    user: {
      id: session.user.id,
      email: session.user.email ?? null,
    },
    accessToken: session.access_token,
  };
}

export function useSupabaseAuth(serverAuthAllowed: boolean): SupabaseAuthState {
  const configured = isSupabaseAuthConfigured();
  const enabled = configured && serverAuthAllowed;

  const [status, setStatus] = useState<AuthStatus>(() => (enabled ? "loading" : "disabled"));
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const sessionRevision = useRef(0);

  useEffect(() => {
    if (!enabled) {
      setStatus("disabled");
      setUser(null);
      setAccessToken(null);
      return;
    }

    let active = true;
    let unsubscribe: (() => void) | null = null;
    setStatus("loading");

    const applySession = (session: Session | null) => {
      if (!active) return;
      sessionRevision.current += 1;
      const next = extractSessionState(session);
      setUser(next.user);
      setAccessToken(next.accessToken);
      setStatus(next.user ? "signed_in" : "signed_out");
    };

    void getSupabaseClient()
      .then((client) => {
        if (!active) return;
        if (!client) {
          setStatus("disabled");
          setUser(null);
          setAccessToken(null);
          return;
        }
        let receivedAuthEvent = false;
        const { data: listener } = client.auth.onAuthStateChange((_event, session) => {
          receivedAuthEvent = true;
          applySession(session);
        });
        unsubscribe = () => listener.subscription.unsubscribe();
        return client.auth.getSession().then(({ data }) => {
          if (!receivedAuthEvent) applySession(data.session);
        }, () => {
          if (!receivedAuthEvent) applySession(null);
        });
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
        setAccessToken(null);
        setStatus("signed_out");
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [enabled]);

  const getAccessToken = useCallback(async (userId: string): Promise<string | null> => {
    if (!enabled) return null;
    try {
      const client = await getSupabaseClient();
      const session = (await client?.auth.getSession())?.data.session;
      return session?.user.id === userId ? session.access_token : null;
    } catch {
      return null;
    }
  }, [enabled]);

  const sendMagicLink = useCallback(
    async (rawEmail: string): Promise<MagicLinkOutcome> => {
      if (!enabled) {
        return { ok: false, message: "Tính năng đăng nhập hiện chưa được bật trên máy chủ." };
      }
      const client = await getSupabaseClient();
      if (!client) {
        return { ok: false, message: "Thiếu cấu hình đăng nhập." };
      }
      const email = rawEmail.trim();
      const redirectTo =
        typeof window !== "undefined" ? `${window.location.origin}${window.location.pathname}` : undefined;
      try {
        const { error } = await client.auth.signInWithOtp({
          email,
          options: {
            shouldCreateUser: true,
            ...(redirectTo ? { emailRedirectTo: redirectTo } : {}),
          },
        });
        if (error) {
          return { ok: false, message: mapMagicLinkError(error.message) };
        }
        return { ok: true };
      } catch {
        return {
          ok: false,
          message: "Không thể kết nối tới dịch vụ xác thực. Vui lòng thử lại sau.",
        };
      }
    },
    [enabled],
  );

  const signOut = useCallback(async (): Promise<SignOutOutcome> => {
    try {
      const client = await getSupabaseClient();
      if (!client) return { ok: false };
      let remotelyRevoked = false;
      try {
        const { error } = await client.auth.signOut({ scope: "local" });
        remotelyRevoked = !error;
      } catch {
        // The SDK removes the device session before attempting remote revocation.
      }
      const revision = sessionRevision.current;
      const { data, error } = await client.auth.getSession();
      if (error || data.session || revision !== sessionRevision.current) return { ok: false };
      setUser(null);
      setAccessToken(null);
      setStatus(enabled ? "signed_out" : "disabled");
      return { ok: true, remotelyRevoked };
    } catch {
      return { ok: false };
    }
  }, [enabled]);

  return {
    enabled,
    status,
    user,
    accessToken,
    getAccessToken,
    sendMagicLink,
    signOut,
  };
}
