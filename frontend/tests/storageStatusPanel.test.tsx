import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CorpusRefreshResult, SourceCoverage, StorageStatus } from "../src/api/types.ts";
import { StorageStatusPanel } from "../src/components/StorageStatusPanel.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function make12Sources(): SourceCoverage[] {
  const catalog: Array<[string, SourceCoverage["kind"], string, SourceCoverage["status"], number]> = [
    ["Hugging Face Blog", "rss", "https://huggingface.co/blog/feed.xml", "healthy", 18],
    ["arXiv cs.CL", "arxiv", "cs.CL", "healthy", 40],
    ["LangGraph Releases", "github", "langchain-ai/langgraph", "healthy", 12],
    ["Cloudflare Engineering", "rss", "https://blog.cloudflare.com/rss/", "stale", 6],
    ["Python Insider", "rss", "https://blog.python.org/rss.xml", "empty", 0],
    ["arXiv cs.AI", "arxiv", "cs.AI", "healthy", 35],
    ["arXiv cs.LG", "arxiv", "cs.LG", "healthy", 30],
    ["Hugging Face Transformers", "github", "huggingface/transformers", "healthy", 14],
    ["vLLM", "github", "vllm-project/vllm", "stale", 5],
    ["Google AI Blog", "rss", "https://blog.google/innovation-and-ai/technology/ai/rss/", "healthy", 9],
    ["OpenAI News", "rss", "https://openai.com/news/rss.xml", "healthy", 11],
    ["Simon Willison", "rss", "https://simonwillison.net/atom/everything/", "empty", 0],
  ];

  return catalog.map(([name, kind, locator, status, live], idx) => ({
    source_id: `src-${idx + 1}`,
    name,
    kind,
    locator,
    article_count: live > 0 ? live + 2 : 0,
    live_count: live,
    oldest_published_at: live > 0 ? "2026-11-20T08:00:00Z" : null,
    latest_published_at: live > 0 ? "2026-12-16T08:00:00Z" : null,
    expires_at_min: live > 0 ? "2026-12-20T08:00:00Z" : null,
    expires_at_max: live > 0 ? "2027-01-15T08:00:00Z" : null,
    status,
  }));
}

function makeStatus(overrides?: Partial<StorageStatus>): StorageStatus {
  return {
    coverage: {
      storage_backend: "supabase",
      generated_at: "2026-12-17T10:00:00Z",
      sources: make12Sources(),
    },
    tables: {
      articles: 512,
      sources: 12,
      runs: 30,
      crawl_cache: 12,
      feedback: 4,
      profiles: 2,
    },
    deployment: {
      storage_backend: "supabase",
      db_configured: true,
      supabase_host: "aws-0-ap-southeast-1.pooler.supabase.com",
      pooler_port: 6543,
      transaction_pooler: true,
      auth_enabled: true,
      public_supabase_url: "https://project-ref.supabase.co",
      server_keys_status: {
        gemini: "configured",
        groq: "missing",
        openai: "configured",
        cron_secret: "configured",
        service_role: "missing",
      },
    },
    ...overrides,
  };
}

it("renders 12 coverage rows, status text labels, DB counts, and masked env key states without leaking any full key", async () => {
  const fullSecretAnonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.super-secret-full-anon-key-999";
  vi.stubEnv("VITE_SUPABASE_URL", "https://client-project.supabase.co/rest/v1?secret=ignore");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", fullSecretAnonKey);

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(makeStatus())));

  const { container } = render(<StorageStatusPanel />);

  const table = await screen.findByTestId("storage-coverage-table");
  const bodyRows = table.querySelectorAll("tbody tr");
  expect(bodyRows).toHaveLength(12);

  // Status badges include text labels (not color only)
  expect(screen.getByTestId("coverage-status-src-1").textContent).toContain("healthy");
  expect(screen.getByTestId("coverage-status-src-1").textContent).toContain("Ổn định");
  expect(screen.getByTestId("coverage-status-src-4").textContent).toContain("stale");
  expect(screen.getByTestId("coverage-status-src-4").textContent).toContain("Cũ");
  expect(screen.getByTestId("coverage-status-src-5").textContent).toContain("empty");
  expect(screen.getByTestId("coverage-status-src-5").textContent).toContain("Trống");

  // All 6 DB table counts
  expect(screen.getByTestId("table-count-articles").textContent).toContain("512");
  expect(screen.getByTestId("table-count-sources").textContent).toContain("12");
  expect(screen.getByTestId("table-count-runs").textContent).toContain("30");
  expect(screen.getByTestId("table-count-crawl_cache").textContent).toContain("12");
  expect(screen.getByTestId("table-count-feedback").textContent).toContain("4");
  expect(screen.getByTestId("table-count-profiles").textContent).toContain("2");

  // Deployment & Transaction Pooler check
  expect(screen.getByTestId("storage-pooler-badge").textContent).toContain("Transaction Pooler");
  expect(screen.getByTestId("server-key-gemini").textContent).toContain("configured");
  expect(screen.getByTestId("server-key-groq").textContent).toContain("missing");
  expect(screen.getByTestId("server-key-cron_secret").textContent).toContain("configured");
  expect(screen.getByTestId("server-key-service_role").textContent).toContain("missing");

  // Client env: host only for URL, configured/missing only for anon key — never any key string
  const clientUrlRow = screen.getByTestId("client-env-supabase-url");
  expect(clientUrlRow.textContent).toContain("client-project.supabase.co");
  expect(clientUrlRow.textContent).not.toContain("/rest/v1");
  expect(clientUrlRow.textContent).not.toContain("secret=ignore");

  const clientKeyRow = screen.getByTestId("client-env-supabase-anon-key");
  expect(clientKeyRow.textContent).toContain("configured");
  expect(container.innerHTML).not.toContain(fullSecretAnonKey);
  expect(container.textContent).not.toContain("super-secret-full-anon-key");
  expect(container.textContent).not.toContain("eyJhbGci");
});

it("runs the corpus refresh flow with disabled spinner state, displays stats, and re-fetches status", async () => {
  vi.stubEnv("VITE_SUPABASE_URL", "");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");

  let resolveRefresh!: (response: Response) => void;
  const refreshPromise = new Promise<Response>((resolve) => {
    resolveRefresh = resolve;
  });

  const refreshPayload: CorpusRefreshResult = {
    fetched: 42,
    inserted: 17,
    updated: 25,
    purged: 9,
    errors: [{ source_id: "src-5", code: "fetch_failed" }],
    errors_count: 1,
    duration_ms: 8120.4,
    partial: false,
  };

  let statusCalls = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/dev/storage/status" && init?.method === "GET") {
      statusCalls += 1;
      const status = makeStatus();
      if (statusCalls >= 2 && status.tables) {
        status.tables.articles = 529;
      }
      return Response.json(status);
    }
    if (url === "/api/dev/corpus/refresh" && init?.method === "POST") {
      return refreshPromise;
    }
    throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<StorageStatusPanel />);
  await screen.findByTestId("storage-coverage-table");
  expect(screen.getByTestId("table-count-articles").textContent).toContain("512");
  expect(screen.getByTestId("client-env-supabase-anon-key").textContent).toContain("missing");

  const refreshBtn = screen.getByTestId<HTMLButtonElement>("storage-refresh-corpus-btn");
  fireEvent.click(refreshBtn);

  // Disabled + motion-reduce-aware spinner while pending
  expect(refreshBtn.disabled).toBe(true);
  expect(refreshBtn.querySelector(".motion-reduce\\:animate-none")).toBeTruthy();

  resolveRefresh(Response.json(refreshPayload));

  const summary = await screen.findByTestId("storage-refresh-result");
  expect(summary.textContent).toContain("42");
  expect(summary.textContent).toContain("17");
  expect(summary.textContent).toContain("25");
  expect(summary.textContent).toContain("9");
  expect(summary.textContent).toContain("1");
  expect(summary.textContent).toContain("8.12 s");
  expect(screen.getByTestId("storage-refresh-errors-list").textContent).toContain("src-5: fetch_failed");

  // Re-fetched status updated DB count and re-enabled button
  await waitFor(() => {
    expect(screen.getByTestId("table-count-articles").textContent).toContain("529");
    expect(refreshBtn.disabled).toBe(false);
  });
  expect(statusCalls).toBe(2);
});

it("shows inline error on refresh failure and handles unavailable storage status safely", async () => {
  const unavailableStatus = makeStatus({
    coverage: null,
    tables: null,
    storage_status: "unavailable",
  });
  unavailableStatus.deployment.supabase_host = "<img src=x onerror=alert(1)>";

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/dev/storage/status") return Response.json(unavailableStatus);
    if (url === "/api/dev/corpus/refresh" && init?.method === "POST") {
      return Response.json(
        { error: { code: "storage_unavailable", message: "Storage offline." } },
        { status: 503 },
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<StorageStatusPanel />);

  expect(await screen.findByTestId("storage-unavailable-banner")).toBeTruthy();
  expect(screen.queryByTestId("storage-coverage-table")).toBeNull();
  expect(screen.queryByTestId("storage-tables-panel")).toBeNull();

  // Deployment card still renders safely as text nodes (no XSS)
  const deployment = screen.getByTestId("storage-deployment-panel");
  expect(deployment.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(deployment.querySelector("img")).toBeNull();

  fireEvent.click(screen.getByTestId("storage-refresh-corpus-btn"));
  const refreshErr = await screen.findByTestId("storage-refresh-error");
  expect(refreshErr.textContent).toContain("Kho lưu trữ dữ liệu trên máy chủ hiện không sẵn sàng");
});
