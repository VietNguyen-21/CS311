import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { BriefRequest, DiscoverTopic, RetrieveRequest } from "../src/api/types.ts";
import { DISCOVER_DEFAULT_INTERESTS } from "../src/lib/discover.ts";
import { THEME_STORAGE_KEY } from "../src/lib/theme.ts";
import {
  health,
  makeDiscoverCards,
  makeDiscoverResponse,
  makeRetrieveResponse,
  makeSelectedArticlesResult,
  sampleCorpusStats,
  sseForResult,
} from "./fixtures.ts";

function installMatchMedia(initialDark: boolean) {
  let dark = initialDark;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        if (query === "(prefers-color-scheme: dark)") return dark;
        return false;
      },
      media: query,
      onchange: null,
      addEventListener: (_event: string, cb: (event: MediaQueryListEvent) => void) => {
        if (query === "(prefers-color-scheme: dark)") listeners.add(cb);
      },
      removeEventListener: (_event: string, cb: (event: MediaQueryListEvent) => void) => {
        listeners.delete(cb);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })),
  );

  return {
    setDark(next: boolean) {
      dark = next;
      const event = { matches: next, media: "(prefers-color-scheme: dark)" } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function setupPhase8Mocks(overrides?: {
  discover?: (url: string) => Response;
  retrieve?: (body: RetrieveRequest) => Response;
  stream?: (body: BriefRequest) => Response;
}) {
  const discoverCalls: string[] = [];
  const retrieveCalls: RetrieveRequest[] = [];
  const streamCalls: BriefRequest[] = [];

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/health") return Response.json(health(false));
    if (url === "/api/corpus/stats") return Response.json(sampleCorpusStats);
    if (url.startsWith("/api/discover")) {
      discoverCalls.push(url);
      if (overrides?.discover) return overrides.discover(url);
      const parsed = new URL(url, "http://localhost");
      const topic = (parsed.searchParams.get("topic") ?? "for_you") as DiscoverTopic;
      return Response.json(makeDiscoverResponse(topic));
    }
    if (url === "/api/retrieve") {
      const body = JSON.parse(String(init?.body ?? "{}")) as RetrieveRequest;
      retrieveCalls.push(body);
      if (overrides?.retrieve) return overrides.retrieve(body);
      return Response.json(makeRetrieveResponse(body.query));
    }
    if (url === "/api/briefs/stream") {
      const body = JSON.parse(String(init?.body ?? "{}")) as BriefRequest;
      streamCalls.push(body);
      if (overrides?.stream) return overrides.stream(body);
      return new Response(sseForResult(makeSelectedArticlesResult(body.article_ids ?? [])));
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  vi.stubGlobal("fetch", fetchMock);
  return { discoverCalls, retrieveCalls, streamCalls, fetchMock };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Phase 8 Theme & Pre-paint Script", () => {
  it("defaults to system theme, follows live OS updates, overrides manually, and resets cleanly", async () => {
    const media = installMatchMedia(true);
    setupPhase8Mocks();
    render(<App />);

    await screen.findByTestId("discover-grid");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.length).toBe(0);
    expect(screen.getByTestId("theme-btn-system").getAttribute("aria-pressed")).toBe("true");

    act(() => media.setDark(false));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(localStorage.length).toBe(0);

    fireEvent.click(screen.getByTestId("theme-btn-dark"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(Object.keys(localStorage)).toEqual([THEME_STORAGE_KEY]);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    // Manual override ignores OS changes
    act(() => media.setDark(false));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    // Reset to system removes veribrief-theme and syncs to OS immediately
    fireEvent.click(screen.getByTestId("theme-btn-system"));
    expect(localStorage.length).toBe(0);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("places the synchronous pre-paint theme script immediately after meta[name=theme-color] in index.html", () => {
    const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    const metaIndex = html.indexOf('<meta name="theme-color" content="#FAF9F5" />');
    const scriptIndex = html.indexOf("<script>", metaIndex);
    const moduleIndex = html.indexOf('<script type="module" src="/src/main.tsx"></script>');

    expect(metaIndex).toBeGreaterThan(-1);
    expect(scriptIndex).toBeGreaterThan(metaIndex);
    expect(scriptIndex).toBeLessThan(moduleIndex);
    expect(html).not.toContain('data-theme="light"');
    expect(html).toContain('localStorage.getItem("veribrief-theme")');
    expect(html).toContain('prefers-color-scheme: dark');
  });
});

describe("Phase 8 Discover Feed", () => {
  it("loads Discover immediately with the active default interests and zero LLM calls", async () => {
    const { discoverCalls, streamCalls, retrieveCalls } = setupPhase8Mocks();
    render(<App />);

    await screen.findByTestId("discover-card-featured-a_disc_1");
    expect(discoverCalls).toHaveLength(1);
    const parsed = new URL(discoverCalls[0], "http://localhost");
    expect(parsed.pathname).toBe("/api/discover");
    expect(parsed.searchParams.get("topic")).toBe("for_you");
    expect(parsed.searchParams.get("days")).toBe("7");
    expect(parsed.searchParams.getAll("interest")).toEqual([...DISCOVER_DEFAULT_INTERESTS]);
    expect(streamCalls).toHaveLength(0);
    expect(retrieveCalls).toHaveLength(0);
  });

  it("switches all 7 Topic Pills with exact contract topic params and shows fallback metadata on topic=all", async () => {
    const { discoverCalls } = setupPhase8Mocks();
    render(<App />);
    await screen.findByTestId("discover-grid");

    const topics: DiscoverTopic[] = ["all", "ai_llm", "systems", "security", "open_source", "arxiv", "for_you"];
    for (const topic of topics) {
      fireEvent.click(screen.getByTestId(`topic-pill-${topic}`));
      await waitFor(() => {
        const lastUrl = discoverCalls.at(-1)!;
        expect(new URL(lastUrl, "http://localhost").searchParams.get("topic")).toBe(topic);
      });
      if (topic === "all") {
        await screen.findByTestId("discover-featured-fallback-meta");
        expect(screen.queryByText("Cụm chủ đề khớp")).toBeNull();
      }
    }
  });

  it("renders DiscoverErrorState on 503 storage_unavailable and never renders demo cards", async () => {
    setupPhase8Mocks({
      discover: () =>
        Response.json(
          { error: { code: "storage_unavailable", message: "Storage offline." } },
          { status: 503 },
        ),
    });
    render(<App />);

    const err = await screen.findByTestId("discover-error");
    expect(err.textContent).toContain("storage_unavailable");
    expect(screen.queryByTestId("discover-grid")).toBeNull();
  });

  it("omits featured wide card when fewer than 4 items are returned", async () => {
    setupPhase8Mocks({
      discover: () => Response.json(makeDiscoverResponse("for_you", makeDiscoverCards("for_you").slice(0, 3))),
    });
    render(<App />);

    await screen.findByTestId("discover-card-a_disc_1");
    expect(screen.queryByTestId("discover-card-featured-a_disc_1")).toBeNull();
  });
});

describe("Phase 8 Search/Retrieve, Multi-Select Basket & On-Demand Verify", () => {
  it("uses the server-default profile for guest Discover, search and verify before customization and after reset", async () => {
    const { discoverCalls, retrieveCalls, streamCalls } = setupPhase8Mocks();
    render(<App />);

    const checkDefaultActions = async (run: number) => {
      await screen.findByTestId("discover-grid");
      const url = new URL(discoverCalls.at(-1)!, "http://localhost");
      expect(url.searchParams.getAll("interest")).toEqual([...DISCOVER_DEFAULT_INTERESTS]);
      expect(url.searchParams.getAll("exclude")).toEqual([]);
      fireEvent.click(screen.getByTestId("rail-search-trigger"));
      fireEvent.change(screen.getByTestId("search-query-input"), { target: { value: "RAG quảng cáo" } });
      fireEvent.click(screen.getByTestId("search-submit-btn"));
      await screen.findByTestId("search-hit-a_disc_1");
      fireEvent.click(screen.getByTestId("search-panel-close"));
      fireEvent.click(screen.getByTestId("discover-verify-a_disc_1"));
      await screen.findByTestId("split-workbench");
      const searched = retrieveCalls[run].profile;
      expect(searched?.interests).toEqual([...DISCOVER_DEFAULT_INTERESTS]);
      expect(searched?.excluded_topics ?? []).toEqual([]);
      expect(streamCalls[run].profile).toEqual(searched);
      fireEvent.click(screen.getByTestId("detail-back-btn"));
    };

    await checkDefaultActions(0);
    fireEvent.click(screen.getByTestId("personalize-btn"));
    fireEvent.change(screen.getByTestId("personalize-exclude-input"), { target: { value: "quảng cáo" } });
    fireEvent.click(screen.getByTestId("personalize-exclude-add-btn"));
    fireEvent.click(screen.getByTestId("personalize-apply-btn"));
    await waitFor(() => expect(new URL(discoverCalls.at(-1)!, "http://localhost").searchParams.getAll("exclude"))
      .toEqual(["quảng cáo"]));
    fireEvent.click(screen.getByTestId("personalize-btn"));
    fireEvent.click(screen.getByTestId("personalize-reset-btn"));
    await checkDefaultActions(1);
  });

  it("submits POST /api/retrieve with active profile, displays reasons/run_mode, and verifies selected article_ids", async () => {
    const { retrieveCalls, streamCalls } = setupPhase8Mocks();
    render(<App />);
    await screen.findByTestId("discover-grid");

    // Select one article from Discover first
    fireEvent.click(screen.getByTestId("discover-select-a_disc_3"));

    // Open Search/Retrieve panel and search
    fireEvent.click(screen.getByTestId("rail-search-trigger"));
    fireEvent.change(screen.getByTestId("search-query-input"), { target: { value: "đánh giá RAG" } });
    fireEvent.click(screen.getByTestId("search-submit-btn"));

    const meta = await screen.findByTestId("search-meta");
    expect(meta.getAttribute("data-run-mode")).toBe("byok");
    expect(meta.getAttribute("data-reranked")).toBe("true");
    expect(meta.textContent).toContain("2 ứng viên");
    expect(screen.getByTestId("search-reason-a_disc_1").textContent).toContain(
      "Trực tiếp phân tích phương pháp đánh giá",
    );

    expect(retrieveCalls).toHaveLength(1);
    expect(retrieveCalls[0].query).toBe("đánh giá RAG");
    expect(retrieveCalls[0].profile?.interests.length).toBeGreaterThanOrEqual(1);

    // Select a search hit (shared basket now has 2 articles)
    fireEvent.click(screen.getByTestId("search-select-a_disc_1"));
    expect(screen.getByTestId("search-selection-tray").textContent).toContain("Đã chọn 2/10 bài viết");

    // Verify selected articles
    fireEvent.click(screen.getByTestId("search-verify-selected-btn"));
    await screen.findByTestId("split-workbench");
    expect(screen.queryByTestId("search-panel")).toBeNull();

    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0].article_ids).toEqual(["a_disc_3", "a_disc_1"]);
    expect(streamCalls[0].workspace).toBe("user");
    expect(streamCalls[0].profile.interests.length).toBeGreaterThanOrEqual(1);
  });

  it.each([
    {
      name: "502 provider_error (stage rerank)",
      status: 502,
      body: {
        error: {
          code: "provider_error",
          message: "Rate limit",
          stage: "rerank",
          error_kind: "rate_limit",
        },
      },
      expectedText: /giới hạn tốc độ \(429\)/,
    },
    {
      name: "400 option_unavailable",
      status: 400,
      body: {
        error: {
          code: "option_unavailable",
          message: "Provider not configured",
        },
      },
      expectedText: /Nhà cung cấp AI mặc định của máy chủ chưa được cấu hình/,
    },
    {
      name: "503 storage_unavailable",
      status: 503,
      body: {
        error: {
          code: "storage_unavailable",
          message: "DB down",
        },
      },
      expectedText: /Kho dữ liệu bài viết hiện không khả dụng/,
    },
  ])("renders Vietnamese error for Search $name without silent fallback", async ({ status, body, expectedText }) => {
    setupPhase8Mocks({
      retrieve: () => Response.json(body, { status }),
    });
    render(<App />);
    await screen.findByTestId("discover-grid");

    fireEvent.click(screen.getByTestId("rail-search-trigger"));
    fireEvent.change(screen.getByTestId("search-query-input"), { target: { value: "RAG" } });
    fireEvent.click(screen.getByTestId("search-submit-btn"));

    const errorBox = await screen.findByTestId("search-error");
    expect(errorBox.textContent).toMatch(expectedText);
    expect(screen.queryByTestId("search-hit-a_disc_1")).toBeNull();
  });

  it("recovers cleanly from 422 invalid_request on article_ids verify by clearing selection and refreshing Discover", async () => {
    const { discoverCalls } = setupPhase8Mocks({
      stream: () =>
        Response.json(
          { error: { code: "invalid_request", message: "One or more selected articles are unavailable. Fields: article_ids." } },
          { status: 422 },
        ),
    });
    render(<App />);
    await screen.findByTestId("discover-grid");

    fireEvent.click(screen.getByTestId("discover-select-a_disc_1"));
    fireEvent.click(screen.getByTestId("discover-select-a_disc_2"));
    fireEvent.click(screen.getByTestId("discover-verify-selected-btn"));

    const banner = await screen.findByTestId("error-banner");
    expect(banner.textContent).toContain("không còn hợp lệ hoặc đã hết hạn lưu trữ");

    const callsBeforeRefresh = discoverCalls.length;
    fireEvent.click(screen.getByTestId("detail-refresh-discover-btn"));
    await waitFor(() => expect(discoverCalls.length).toBeGreaterThan(callsBeforeRefresh));
    await screen.findByTestId("discover-grid");
    // Basket was cleared on 422
    expect(screen.queryByTestId("discover-basket-bar")).toBeNull();
  });

  it("creates an active custom profile when the guest adds one interest to Mặc định", async () => {
    const { discoverCalls, retrieveCalls, streamCalls } = setupPhase8Mocks();
    render(<App />);
    await screen.findByTestId("discover-grid");

    fireEvent.click(screen.getByTestId("rail-nav-profile"));
    const original = screen.getByTestId("discover-default-profile-card");
    expect(original.textContent).toContain("Mặc định");
    expect(original.textContent).toContain("Đang kích hoạt");
    expect(original.textContent).toContain("Chủ đề loại trừ (0/30)");
    expect(screen.getByTestId("profile-card-ai-rag").textContent).not.toContain("Đang kích hoạt");
    const input = screen.getByRole("textbox", { name: "Thêm chủ đề quan tâm cho Mặc định" });
    fireEvent.change(input, { target: { value: "SQLite" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("Hồ sơ tùy chỉnh").closest("article")?.textContent).toContain("Đang kích hoạt");
    expect(original.textContent).not.toContain("SQLite");

    fireEvent.click(screen.getByTestId("rail-nav-discover"));
    await screen.findByTestId("discover-grid");
    const interests = [...DISCOVER_DEFAULT_INTERESTS, "SQLite"];
    const url = new URL(discoverCalls.at(-1)!, "http://localhost");
    expect(url.searchParams.getAll("interest")).toEqual(interests);
    expect(url.searchParams.getAll("exclude")).toEqual([]);
    fireEvent.click(screen.getByTestId("rail-search-trigger"));
    fireEvent.change(screen.getByTestId("search-query-input"), { target: { value: "RAG" } });
    fireEvent.click(screen.getByTestId("search-submit-btn"));
    await screen.findByTestId("search-hit-a_disc_1");
    fireEvent.click(screen.getByTestId("search-panel-close"));
    fireEvent.click(screen.getByTestId("discover-verify-a_disc_1"));
    await screen.findByTestId("split-workbench");
    expect(retrieveCalls[0].profile).toMatchObject({ interests, excluded_topics: [] });
    expect(streamCalls[0].profile).toEqual(retrieveCalls[0].profile);
  });
});

describe("Phase 8 Personalization Drawer (B1 & Dual Language Controls)", () => {
  it("sends only real server source IDs, separates article vs output language, clears basket on filter change, and resets guest overrides", async () => {
    const { discoverCalls, streamCalls } = setupPhase8Mocks();
    render(<App />);
    await screen.findByTestId("discover-grid");

    // Queue an article in basket before changing filters
    fireEvent.click(screen.getByTestId("discover-select-a_disc_1"));
    expect(screen.getByTestId("discover-basket-bar")).toBeTruthy();

    // Open Personalization Drawer
    fireEvent.click(screen.getByTestId("personalize-btn"));
    const drawer = await screen.findByTestId("personalize-drawer");
    expect(drawer.textContent).toContain(
      "Nguồn tin tùy chỉnh chỉ hiển thị bài viết trong Khám phá sau khi được thu thập vào kho dữ liệu.",
    );

    // Select a real server source ID from /api/corpus/stats
    const hfCheckbox = screen.getByTestId("personalize-source-srv-src-hf-0001").querySelector("input")!;
    fireEvent.click(hfCheckbox);

    // Keep article language = Tất cả (must omit language param!), set output language = en, days = 30
    fireEvent.click(screen.getByTestId("article-lang-all"));
    fireEvent.click(screen.getByTestId("output-lang-en"));
    fireEvent.click(screen.getByTestId("horizon-days-30"));
    fireEvent.click(screen.getByTestId("personalize-apply-btn"));

    await waitFor(() => {
      const last = new URL(discoverCalls.at(-1)!, "http://localhost");
      expect(last.searchParams.getAll("source_id")).toEqual(["srv-src-hf-0001"]);
      expect(last.searchParams.getAll("language")).toEqual([]);
      expect(last.searchParams.get("days")).toBe("30");
    });

    // Basket cleared because filters changed!
    expect(screen.queryByTestId("discover-basket-bar")).toBeNull();
    // Guest edits stay RAM-only (no extra localStorage keys)
    expect(localStorage.length).toBe(0);

    // Verify an article and confirm output language="en" and real server source_id in profile.filters
    fireEvent.click(await screen.findByTestId("discover-verify-a_disc_1"));
    await screen.findByTestId("split-workbench");
    expect(streamCalls[0].options?.language).toBe("en");
    expect(streamCalls[0].profile.filters?.source_ids).toEqual(["srv-src-hf-0001"]);
    expect(streamCalls[0].profile.filters?.languages).toBeUndefined();

    // Reset selects the default profile and sends its interests.
    fireEvent.click(screen.getByTestId("detail-back-btn"));
    fireEvent.click(screen.getByTestId("personalize-btn"));
    fireEvent.click(screen.getByTestId("personalize-reset-btn"));

    await waitFor(() => {
      const last = new URL(discoverCalls.at(-1)!, "http://localhost");
      expect(last.searchParams.get("topic")).toBe("for_you");
      expect(last.searchParams.get("days")).toBe("7");
      expect(last.searchParams.getAll("interest")).toEqual([...DISCOVER_DEFAULT_INTERESTS]);
      expect(last.searchParams.getAll("source_id")).toEqual([]);
    });
  });
});
