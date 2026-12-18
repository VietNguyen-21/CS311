import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSupabaseAuth } from "../src/lib/supabaseAuth.ts";
import { useAccountSync } from "../src/lib/useAccountSync.ts";

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  createClient.mockReset();
});

it("reports a missing account token as a retryable profile load error", async () => {
  const getAccessToken = vi.fn().mockResolvedValueOnce(null).mockResolvedValue("fixture-token");
  const fetchMock = vi.fn(async (url: string) =>
    Response.json(url.startsWith("/api/me/runs") ? { items: [], next_cursor: null } : []));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useAccountSync({
    signedIn: true,
    userId: "fixture-user",
    getAccessToken,
    onProfilesHydrated: () => {},
    onSourcesHydrated: () => {},
    onSourceServerIdLinked: () => {},
    onNotify: () => {},
  }));
  await waitFor(() => expect(result.current.profileLoad).toMatchObject({ kind: "error" }));
  expect(fetchMock).not.toHaveBeenCalled();
  act(() => result.current.refreshAll());
  await waitFor(() => expect(result.current.profileLoad).toEqual({ kind: "ready" }));
});

it("keeps Supabase Auth unloaded when public config or server support is missing", () => {
  vi.stubEnv("VITE_SUPABASE_URL", "");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");
  const { result, rerender } = renderHook(({ allowed }) => useSupabaseAuth(allowed), {
    initialProps: { allowed: true },
  });
  expect(result.current.status).toBe("disabled");

  vi.stubEnv("VITE_SUPABASE_URL", "https://auth-disabled.invalid");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-fixture");
  rerender({ allowed: false });
  expect(result.current.status).toBe("disabled");
  expect(createClient).not.toHaveBeenCalled();
});

it("reports an email rate limit in Vietnamese with the provider detail removed", async () => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://auth-unit.invalid");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-fixture");
  const signInWithOtp = vi.fn().mockResolvedValue({
    error: { message: "rate limit exceeded: provider-internal-detail" },
  });
  const unsubscribe = vi.fn();
  createClient.mockReturnValue({ auth: {
    getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe } } }),
    signInWithOtp,
  } });
  const { result, unmount } = renderHook(() => useSupabaseAuth(true));
  await waitFor(() => expect(result.current.status).toBe("signed_out"));

  await act(async () => {
    expect(await result.current.sendMagicLink("  reader@example.invalid  ")).toEqual({
      ok: false,
      message: "Bạn vừa yêu cầu liên kết đăng nhập gần đây. Vui lòng chờ ít phút rồi thử lại.",
    });
  });
  expect(signInWithOtp).toHaveBeenCalledWith({
    email: "reader@example.invalid",
    options: { shouldCreateUser: true, emailRedirectTo: window.location.origin + window.location.pathname },
  });
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it.each(["revoked", "unavailable", "offline", "session retained"])(
  "checks the local session after signing out (%s)",
  async (scenario) => {
    vi.stubEnv("VITE_SUPABASE_URL", `https://${scenario.replace(" ", "-")}.invalid`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-fixture");
    let session = { user: { id: "reader" }, access_token: "session-fixture" } as
      { user: { id: string }; access_token: string } | null;
    const signOut = vi.fn(async (options?: { scope: string }) => {
      if (options?.scope === "local" && scenario !== "session retained") session = null;
      if (scenario === "offline") throw new Error("offline");
      return { error: scenario === "revoked" ? null : { status: 503 } };
    });
    createClient.mockReturnValue({ auth: {
      getSession: vi.fn(async () => ({ data: { session }, error: null })),
      onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      signOut,
    } });
    const { result } = renderHook(() => useSupabaseAuth(true));
    await waitFor(() => expect(result.current.status).toBe("signed_in"));

    let outcome;
    await act(async () => { outcome = await result.current.signOut(); });
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(outcome).toMatchObject(scenario === "session retained" ? { ok: false }
      : { ok: true, remotelyRevoked: scenario === "revoked" });
    expect(result.current.status).toBe(scenario === "session retained" ? "signed_in" : "signed_out");
  },
);

it("ignores revocation from an earlier identity even after returning to anonymous", async () => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://late-logout.invalid");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-fixture");
  type SessionFixture = { user: { id: string }; access_token: string };
  const first = { user: { id: "reader" }, access_token: "first-fixture" };
  let session: SessionFixture | null = first;
  let publish!: (event: string, session: SessionFixture | null) => void;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const signOut = vi.fn(async () => {
    session = null;
    publish("SIGNED_OUT", session);
    await pending;
    return { error: null };
  });
  createClient.mockReturnValue({ auth: {
    getSession: vi.fn(async () => ({ data: { session }, error: null })),
    onAuthStateChange: vi.fn((listener) => {
      publish = listener;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    }),
    signOut,
  } });
  const { result } = renderHook(() => useSupabaseAuth(true));
  await waitFor(() => expect(result.current.status).toBe("signed_in"));
  const outcome = result.current.signOut();
  await waitFor(() => expect(result.current.status).toBe("signed_out"));
  act(() => {
    publish("SIGNED_IN", first);
    publish("SIGNED_OUT", null);
  });
  await act(async () => {
    finish();
    expect(await outcome).toEqual({ ok: false });
  });
});
