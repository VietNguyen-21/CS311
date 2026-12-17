import { expect, test } from "@playwright/test";
import type { BriefStreamFrame } from "../../src/api/types.ts";
import { parseSseStream } from "../../src/api/sse.ts";
import { formatDurationMs } from "../../src/lib/messages.ts";
import { citation, expectActiveSentence, fillPaste, expandStepper, usePageChecks } from "./workbench.ts";

interface StreamCaptureWindow extends Window {
  briefStreamBytes?: Promise<number[]>;
}

usePageChecks(test);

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
    test("real Local paste SSE completes and all displayed citations match their source sentences", async ({ page }) => {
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
      const frames: BriefStreamFrame[] = [];
      const bytes = await page.evaluate(() => {
        const capture = (window as StreamCaptureWindow).briefStreamBytes;
        if (!capture) throw new Error("SSE capture init script did not run");
        return capture;
      });
      const stream = new Response(new Uint8Array(bytes)).body;
      if (!stream) throw new Error("FastAPI returned no SSE body");
      await parseSseStream(stream, (event) => { frames.push(event as BriefStreamFrame); });
      expect(frames.at(-1)).toMatchObject({ event: "done", data: { status: "completed" } });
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
