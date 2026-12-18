import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CorpusStats } from "../src/api/types.ts";
import { SourcesView } from "../src/components/SourcesView.tsx";
import { createInitialSources } from "../src/lib/presets.ts";
import type { FollowedSource } from "../src/lib/presets.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderSourcesView(sources: readonly FollowedSource[] = createInitialSources()) {
  return render(
    <SourcesView
      sources={sources}
      latestResult={null}
      onToggleSource={vi.fn()}
      onAddCustomSource={vi.fn()}
      onRemoveCustomSource={vi.fn()}
      onOpenDiscover={vi.fn()}
      onOpenBrief={vi.fn()}
    />,
  );
}

it("renders live counts and latest timestamp for matching Supabase shared sources", async () => {
  const stats: CorpusStats = {
    storage_backend: "supabase",
    generated_at: "2026-12-17T10:00:00Z",
    sources: [
      {
        source_id: "s-arxiv",
        name: "arXiv cs.CL",
        kind: "arxiv",
        locator: "cs.CL",
        article_count: 40,
        live_count: 38,
        oldest_published_at: "2026-11-17T10:00:00Z",
        latest_published_at: "2026-12-16T10:00:00Z",
        expires_at_min: "2026-12-18T10:00:00Z",
        expires_at_max: "2027-01-15T10:00:00Z",
        status: "healthy",
      },
      {
        source_id: "s-python",
        name: "Python Insider",
        kind: "rss",
        locator: "https://blog.python.org/rss.xml",
        article_count: 0,
        live_count: 0,
        oldest_published_at: null,
        latest_published_at: null,
        expires_at_min: null,
        expires_at_max: null,
        status: "empty",
      },
    ],
  };

  const fetchMock = vi.fn().mockResolvedValue(Response.json(stats));
  vi.stubGlobal("fetch", fetchMock);

  const customSource: FollowedSource = {
    id: "custom-1",
    name: "example.com",
    kind: "web",
    locator: "https://example.com/news",
    displayDomain: "example.com/news",
    category: "infra",
    ttlLabel: "Trang web tùy chỉnh",
    active: true,
    custom: true,
    desc: "Custom source",
  };

  renderSourcesView([...createInitialSources(), customSource]);

  const arxivCoverage = await screen.findByTestId("source-coverage-arxiv-cscl");
  expect(arxivCoverage.textContent).toContain("38 bài trong kho");
  expect(arxivCoverage.textContent).toContain("Mới nhất:");
  expect(arxivCoverage.textContent).toContain("2026");

  const pythonCoverage = screen.getByTestId("source-coverage-python-insider");
  expect(pythonCoverage.textContent).toContain("0 bài trong kho");
  expect(pythonCoverage.textContent).toContain("Mới nhất: Chưa có");

  expect(screen.queryByTestId("source-coverage-custom-1")).toBeNull();
  expect(screen.queryByTestId("source-coverage-hf-blog")).toBeNull();
  expect(screen.getAllByText("robots.txt")).toHaveLength(1);
  expect(within(screen.getByTestId("source-preset-custom-1")).getByText("robots.txt")).toBeTruthy();
  const fetchPolicy = screen.getByText(/SafeFetcher luôn chặn truy cập mạng nội bộ để chống SSRF/);
  expect(fetchPolicy.textContent).toContain("Feed RSS, arXiv và GitHub được tải mà không kiểm tra tệp này.");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/corpus/stats");
});

it.each(["memory", "sqlite"] as const)(
  "renders nothing extra when storage_backend is %s",
  async (backend) => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        storage_backend: backend,
        generated_at: "2026-12-17T10:00:00Z",
        sources: [
          {
            source_id: "s-arxiv",
            name: "arXiv cs.CL",
            kind: "arxiv",
            locator: "cs.CL",
            article_count: 10,
            live_count: 10,
            oldest_published_at: "2026-12-01T10:00:00Z",
            latest_published_at: "2026-12-16T10:00:00Z",
            expires_at_min: null,
            expires_at_max: null,
            status: "healthy",
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderSourcesView();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("source-coverage-arxiv-cscl")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("renders nothing extra and logs nothing to console.error when /api/corpus/stats fails", async () => {
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchMock = vi
    .fn()
    .mockResolvedValue(
      Response.json(
        { error: { code: "storage_unavailable", message: "DB unavailable." } },
        { status: 503 },
      ),
    );
  vi.stubGlobal("fetch", fetchMock);

  renderSourcesView();

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId("source-coverage-arxiv-cscl")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(errorSpy).not.toHaveBeenCalled();
});
