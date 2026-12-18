import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { BriefRequest, BriefStreamFrame, DiscoverResponse, RetrieveResponse } from "../../src/api/types.ts";
import { parseSseStream } from "../../src/api/sse.ts";
import { formatDurationMs } from "../../src/lib/messages.ts";
import { citation, expectActiveSentence, fillPaste, expandStepper, usePageChecks } from "./workbench.ts";

interface StreamCaptureWindow extends Window {
  briefStreamBytes?: Promise<number[]>;
}

usePageChecks(test);

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
  );
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    (window as StreamCaptureWindow).briefStreamBytes = new Promise<number[]>((resolve, reject) => {
      window.fetch = async (...args) => {
        const response = await fetchOriginal(...args);
        if (new URL(response.url).pathname === "/api/briefs/stream") {
          // Keep reading the test branch when the app cancels its reader at done.
          void response.clone().arrayBuffer().then(
            (bytes) => resolve(Array.from(new Uint8Array(bytes))),
            reject,
          );
        }
        return response;
      };
    });
  });
});

async function readBriefFrames(page: Page): Promise<BriefStreamFrame[]> {
  const bytes = await page.evaluate(() => {
    const capture = (window as StreamCaptureWindow).briefStreamBytes;
    if (!capture) throw new Error("SSE capture init script did not run");
    return capture;
  });
  const stream = new Response(new Uint8Array(bytes)).body;
  if (!stream) throw new Error("FastAPI returned no SSE body");
  const frames: BriefStreamFrame[] = [];
  await parseSseStream(stream, (event) => { frames.push(event as BriefStreamFrame); });
  expect(frames.at(-1)).toMatchObject({ event: "done", data: { status: "completed" } });
  return frames;
}

test("real dev health exposes only the provider registry metadata", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.ok()).toBe(true);
  const health = await response.json();
  expect(health.dev_mode).toBe(true);
  expect(health.llm).toEqual({
    default_provider: "local",
    default_model: null,
    configured_providers: [],
  });
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(String(viewport.width), () => {
    test.use({ viewport });
    test("real Discover and Local Search verify selected article IDs with a zero-based citation", async ({ page }) => {
      const [feed] = await Promise.all([page.waitForResponse("**/api/discover?*"), page.goto("/")]);
      expect(feed.ok()).toBe(true);
      const discover: DiscoverResponse = await feed.json();
      expect(discover.total).toBe(2);
      expect(discover.items.map(({ article_id }) => article_id)).toEqual(["a_real_rag", "a_real_cloud"]);
      await expect(page.getByTestId("discover-verify-a_real_rag")).toBeVisible();

      const mobileSearch = page.getByTestId("mobile-search-btn");
      const searchTrigger = await mobileSearch.isVisible() ? mobileSearch : page.getByTestId("rail-search-trigger");
      await searchTrigger.click();
      await page.getByTestId("search-query-input").fill("RAG");
      const [search] = await Promise.all([
        page.waitForResponse("**/api/retrieve"),
        page.getByTestId("search-submit-btn").click(),
      ]);
      expect(search.ok()).toBe(true);
      const searched: RetrieveResponse = await search.json();
      expect(searched).toMatchObject({ query: "RAG", run_mode: "local", reranked: false });
      expect(searched.items[0]).toMatchObject({
        article_id: "a_real_rag", reason: expect.stringMatching(/^Local match: /), rerank_score: null,
      });
      await expect(page.getByTestId("search-meta")).toHaveAttribute("data-run-mode", "local");
      await page.getByTestId("search-select-a_real_rag").check();
      const [brief] = await Promise.all([
        page.waitForResponse("**/api/briefs/stream"),
        page.getByTestId("search-verify-selected-btn").click(),
      ]);
      expect(brief.ok()).toBe(true);
      const selected: BriefRequest = brief.request().postDataJSON();
      expect(selected.article_ids).toEqual(["a_real_rag"]);
      expect(selected.inputs).toBeUndefined();
      expect(selected.profile).toEqual(search.request().postDataJSON().profile);
      const frames = await readBriefFrames(page);
      const result = frames.find((frame) => frame.event === "result")?.data;
      if (!result) throw new Error("Completed SSE stream did not contain a result");
      expect(result).toMatchObject({ run_mode: "local", verified: true });
      expect(result.sources.map(({ article_id }) => article_id)).toEqual(["a_real_rag"]);
      const first = result.sources[0].source_sentences[0];
      expect(first).toMatchObject({ sentence_id: 0, text: expect.stringContaining("verifies 50 citations") });
      const claim = result.items[0].claims.find(({ evidence }) =>
        evidence.some(({ sentence_id }) => sentence_id === 0),
      );
      const evidence = claim?.evidence.find(({ sentence_id }) => sentence_id === 0);
      if (!claim || !evidence) throw new Error("The brief did not cite the first source sentence");
      expect(evidence.quote).toBe(first.text);
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await citation(page, claim.id, evidence).click();
      await expectActiveSentence(page, evidence);
    });

    test("real Local paste SSE completes and all displayed citations match their source sentences", async ({ page }) => {
      await page.goto("/");
      const responseHealth = await page.request.get("/api/health");
      expect(await responseHealth.json()).toMatchObject({
        dev_mode: true,
        db_configured: false,
        modes: { local: true },
        llm: { default_provider: "local", configured_providers: [] },
      });
      await fillPaste(page);
      const [response] = await Promise.all([
        page.waitForResponse("**/api/briefs/stream"),
        page.getByTestId("dev-submit-inputs-btn").click(),
      ]);
      expect(response.ok()).toBe(true);
      expect(response.headers()["content-type"]).toMatch(/^text\/event-stream/);
      expect(response.headers()["cache-control"]).toBe("no-cache");
      expect(response.headers()["x-accel-buffering"]).toBe("no");
      expect(Object.keys(response.request().headers()).some((name) => name.startsWith("x-llm-"))).toBe(false);
      const frames = await readBriefFrames(page);
      const result = frames.find((frame) => frame.event === "result")?.data;
      if (!result) throw new Error("Completed SSE stream did not contain a result");
      expect(result).toMatchObject({ run_mode: "local", verified: true });
      const ingestIndex = frames.findIndex((frame) => frame.event === "node_finished" && frame.data.node === "ingest");
      expect(ingestIndex).toBeGreaterThanOrEqual(0);
      expect(ingestIndex).toBeLessThan(frames.findIndex((frame) => frame.event === "run_started"));
      const ingest = frames[ingestIndex];
      if (ingest.event !== "node_finished") throw new Error("Missing ingest duration");
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await expandStepper(page);
      const ingestStep = page.getByTestId("step-ingest");
      await expect(ingestStep).toHaveAttribute("data-status", "ok");
      await expect(ingestStep.getByText(`${formatDurationMs(ingest.data.duration_ms)}`, { exact: true })).toBeVisible();
      await expect(page.getByTestId("step-editor")).toHaveAttribute("data-status", "skipped");
      for (const action of ["copy-md", "download-md", "download-json"]) {
        await expect(page.getByTestId(`export-${action}`)).toBeEnabled();
      }

      let checked = 0;
      for (const item of result.items) {
        for (const claim of [...item.claims, ...item.contradicted_claims]) {
          const digest = page.getByTestId("mobile-pane-digest");
          if (await digest.isVisible()) await digest.click();
          if (claim.verdict === "contradicted") {
            const toggle = page.getByTestId(`contradicted-toggle-${item.id}`);
            if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
          }
          for (const evidence of claim.evidence) {
            if (await digest.isVisible()) await digest.click();
            await citation(page, claim.id, evidence).click();
            await expectActiveSentence(page, evidence);
            checked += 1;
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
      await expect(page.locator('button[data-testid^="citation-"]')).toHaveCount(checked);
      await expect(page.getByTestId("dev-studio-workspace")).toBeVisible();
      await expect(page.getByTestId("dev-annotations-panel")).toHaveCount(0);

      const [adlc] = await Promise.all([
        page.waitForResponse("**/api/dev/metrics/adlc?*"),
        page.getByTestId("dev-tab-adlc").click(),
      ]);
      expect(adlc.ok()).toBe(true);
      const { series } = await adlc.json();
      expect(series[0]).toMatchObject({
        supported_ratio: 1,
        contradicted_ratio: 0,
        feedback_ratios: { correct: 0, incorrect: 0, unsure: 0 },
      });
      expect(series[0].supported).toBeGreaterThanOrEqual(checked);
      const server = page.getByTestId("dev-adlc-server-metrics");
      await expect(server.getByRole("img")).toHaveCount(2);
      await expect(server).toContainText(series[0].version);
    });
  });
}
