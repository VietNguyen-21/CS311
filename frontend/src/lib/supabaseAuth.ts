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
  identityGeneration: number;
  signOutNotice: string | null;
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
  const identity = useRef({ userId: null as string | null, generation: 0 });
  const [identityGeneration, setIdentityGeneration] = useState(0);
  const [signOutNotice, setSignOutNotice] = useState<string | null>(null);
  const authScope = useRef<AbortSignal | null>(null);

  const applySession = useCallback((session: Session | null, status?: AuthStatus) => {
    const next = extractSessionState(session);
    const userId = next.user?.id ?? null;
    if (identity.current.userId !== userId) {
      identity.current = { userId, generation: identity.current.generation + 1 };
      setIdentityGeneration(identity.current.generation);
      setSignOutNotice(null);
    }
    setUser(next.user);
    setAccessToken(next.accessToken);
    setStatus(status ?? (next.user ? "signed_in" : "signed_out"));
  }, []);

  useEffect(() => {
    if (!signOutNotice) return;
    const timer = window.setTimeout(() => setSignOutNotice(null), 3400);
    return () => window.clearTimeout(timer);
  }, [signOutNotice]);

  useEffect(() => {
    if (!enabled) {
      applySession(null, "disabled");
      return;
    }

    const scope = new AbortController();
    authScope.current = scope.signal;
    let unsubscribe: (() => void) | null = null;
    setStatus("loading");
    const updateSession = (session: Session | null) => {
      if (!scope.signal.aborted) applySession(session);
    };

    void getSupabaseClient()
      .then((client) => {
        if (scope.signal.aborted) return;
        if (!client) {
          applySession(null, "disabled");
          return;
        }
        let receivedAuthEvent = false;
        const { data: listener } = client.auth.onAuthStateChange((_event, session) => {
          receivedAuthEvent = true;
          updateSession(session);
        });
        unsubscribe = () => listener.subscription.unsubscribe();
        return client.auth.getSession().then(({ data }) => {
          if (!receivedAuthEvent) updateSession(data.session);
        }, () => {
          if (!receivedAuthEvent) updateSession(null);
        });
      })
      .catch(() => updateSession(null));

    return () => {
      scope.abort();
      unsubscribe?.();
    };
  }, [applySession, enabled]);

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
    const started = identity.current;
    const scope = authScope.current;
    const isCurrent = () => scope && !scope.aborted && (
      identity.current === started ||
      (identity.current.userId === null && identity.current.generation === started.generation + 1)
    );
    const fail = (): SignOutOutcome => {
      if (isCurrent()) setSignOutNotice("Chưa thể xác nhận đăng xuất trên thiết bị này. Vui lòng thử lại.");
      return { ok: false };
    };

    if (!started.userId || !isCurrent()) return { ok: false };
    try {
      const client = await getSupabaseClient();
      if (identity.current !== started || scope?.aborted) return { ok: false };
      if (!client) return fail();
      let remotelyRevoked = false;
      try {
        const { error } = await client.auth.signOut({ scope: "local" });
        remotelyRevoked = !error;
      } catch {
        // The SDK removes the device session before attempting remote revocation.
      }
      if (!isCurrent()) return { ok: false };
      const { data, error } = await client.auth.getSession();
      if (data.session && data.session.user.id !== started.userId) return { ok: false };
      if (!isCurrent() || error || data.session) return fail();
      if (identity.current === started) applySession(null);
      setSignOutNotice(remotelyRevoked
        ? "Đã đăng xuất trên thiết bị này. Bạn có thể tiếp tục ở chế độ ẩn danh."
        : "Đã đăng xuất trên thiết bị này. Chưa thể thu hồi phiên trên máy chủ xác thực.");
      return { ok: true, remotelyRevoked };
    } catch {
      return fail();
    }
  }, [applySession]);

  return {
    enabled,
    status,
    user,
    accessToken,
    identityGeneration,
    signOutNotice,
    getAccessToken,
    sendMagicLink,
    signOut,
  };
}
