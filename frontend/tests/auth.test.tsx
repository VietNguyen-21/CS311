import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSupabaseAuth } from "../src/lib/supabaseAuth.ts";

const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  createClient.mockReset();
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
