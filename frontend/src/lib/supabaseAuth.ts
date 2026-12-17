import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";

export interface AuthUser {
  id: string;
  email: string | null;
}

export type AuthStatus = "disabled" | "loading" | "signed_out" | "signed_in";

export type MagicLinkOutcome = { ok: true } | { ok: false; message: string };

export interface SupabaseAuthState {
  enabled: boolean;
  status: AuthStatus;
  user: AuthUser | null;
  accessToken: string | null;
  getAccessToken: () => Promise<string | null>;
  sendMagicLink: (email: string) => Promise<MagicLinkOutcome>;
  signOut: () => Promise<void>;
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
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    tokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    if (!enabled) {
      setStatus("disabled");
      setUser(null);
      setAccessToken(null);
      tokenRef.current = null;
      return;
    }

    let active = true;
    let unsubscribe: (() => void) | null = null;
    setStatus("loading");

    const applySession = (session: Session | null) => {
      if (!active) return;
      const next = extractSessionState(session);
      setUser(next.user);
      setAccessToken(next.accessToken);
      tokenRef.current = next.accessToken;
      setStatus(next.user ? "signed_in" : "signed_out");
    };

    void getSupabaseClient()
      .then((client) => {
        if (!active) return;
        if (!client) {
          setStatus("disabled");
          setUser(null);
          setAccessToken(null);
          tokenRef.current = null;
          return;
        }
        const { data: listener } = client.auth.onAuthStateChange((_event, session) => {
          applySession(session);
        });
        unsubscribe = () => listener.subscription.unsubscribe();
        return client.auth.getSession().then(({ data }) => applySession(data.session));
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
        setAccessToken(null);
        tokenRef.current = null;
        setStatus("signed_out");
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [enabled]);

  const getAccessToken = useCallback(async (): Promise<string | null> => {
    if (!enabled) return null;
    const client = await getSupabaseClient();
    if (!client) return null;
    try {
      const { data } = await client.auth.getSession();
      const token = data.session?.access_token ?? null;
      tokenRef.current = token;
      return token;
    } catch {
      return tokenRef.current;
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

  const signOut = useCallback(async () => {
    const client = await getSupabaseClient();
    if (client) {
      try {
        await client.auth.signOut();
      } catch {
        // Clear local state even if network sign-out fails.
      }
    }
    setUser(null);
    setAccessToken(null);
    tokenRef.current = null;
    setStatus(enabled ? "signed_out" : "disabled");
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
