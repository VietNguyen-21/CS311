import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { BriefRequest, BriefResult } from "../../src/api/types.ts";
import { byokError, failedSse, health, makeResult, pasteText, runningSse, successfulSse } from "../fixtures.ts";
import { citation, expectActiveSentence, fillPaste, insideSourceViewport, sourceSentence } from "./workbench.ts";

async function mockHealth(page: Page, devMode = false) {
  await page.route("**/api/health", (route) => route.fulfill({ json: health(devMode) }));
}

async function mockResult(page: Page, body = successfulSse()) {
  await page.route("**/api/briefs/stream", (route) =>
    route.fulfill({ contentType: "text/event-stream", body }));
}

async function capture(page: Page, state: string) {
  const dir = process.env.VERIBRIEF_P5_SCREEN_DIR;
  if (!dir) return;
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Screenshot requires a fixed viewport");
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${viewport.width}x${viewport.height}-${state}.png`) });
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test("paste, follow supported and contradicted citations, and export the verified brief", async ({ page, context }) => {
  await mockHealth(page);
  await mockResult(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const empty = page.getByTestId("empty-state");
  await expect(empty).toBeVisible();
  await empty.scrollIntoViewIfNeeded();
  await expectNoHorizontalOverflow(page);
  await capture(page, "empty");
  await fillPaste(page);
  await page.getByTestId("run-brief-btn").click();

  await expect(page.getByTestId("step-finalize")).toHaveAttribute("data-status", "ok");
  await expect(page.getByTestId("step-finalize")).toContainText("33 ms");
  await expect(page.getByTestId("step-verifier")).toContainText(/vòng 2/i);
  await expect(page.getByTestId("step-verifier")).toContainText("41 ms");
  await expect(page.getByTestId("step-editor")).toContainText(/vòng 1/i);
  await expect(page.getByTestId("pipeline-stepper")).toContainText("content_too_short");
  await expect(page.getByText("Mở rộng từ bộ lọc")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  const result = makeResult();
  const supported = result.items[0].claims[0];
  const evidence = supported.evidence[0];
  const mobile = page.viewportSize()!.width < 1024;
  if (mobile) {
    await expect(page.getByRole("tab", { name: "Bản tin đã kiểm chứng" })).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("mobile-tab-digest").scrollIntoViewIfNeeded();
    await capture(page, "mobile-tabs");
  } else {
    expect(await insideSourceViewport(sourceSentence(page, evidence))).toBe(false);
    await expect(page.getByTestId("mobile-tab-sources")).toBeHidden();
  }

  await citation(page, supported.id, evidence).click();
  if (mobile) {
    await expect(page.getByRole("tab", { name: "Nguồn đối chiếu" })).toHaveAttribute("aria-selected", "true");
  }
  await expectActiveSentence(page, evidence);
  await expectNoHorizontalOverflow(page);
  await capture(page, "result-active-citation");

  if (mobile) await page.getByTestId("mobile-tab-digest").click();
  await page.getByTestId("contradicted-toggle-item_a_web").click();
  const contradicted = result.items[1].contradicted_claims[0];
  const contradiction = contradicted.evidence[0];
  await citation(page, contradicted.id, contradiction).click();
  await expect(page.getByTestId("source-a_web").getByRole("heading", { name: "Báo cáo hiệu năng" })).toBeVisible();
  await expectActiveSentence(page, contradiction);

  await page.getByTestId("export-copy-md").click();
  await expect(page.getByText("Đã sao chép Markdown vào bộ nhớ tạm.")).toBeVisible();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  // The system clipboard can convert LF to CRLF on Windows.
  expect(clipboard.replaceAll("\r\n", "\n")).toBe(result.export_markdown);
  await expectDownloads(page, result);
});

async function expectDownloads(page: Page, result: BriefResult) {
  const download = async (extension: "md" | "json") => {
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId(`export-download-${extension}`).click(),
    ]);
    expect(file.suggestedFilename()).toBe(`veribrief-${result.run_id}.${extension}`);
    return readFile(await file.path(), "utf8");
  };
  expect(await download("md")).toBe(result.export_markdown);
  const exported = JSON.parse(await download("json")) as BriefResult;
  expect(exported).not.toHaveProperty("trace");
  expect(exported.run_id).toBe(result.run_id);
  expect(exported.items.length).toBe(result.items.length);
  expect(exported.items.flatMap((item) => item.claims.map(({ id }) => id))).toEqual(["cl_supported", "cl_web"]);
  for (const item of exported.items) {
    expect(item.claims.every((claim) => claim.published === true)).toBe(true);
    expect(item.contradicted_claims).toEqual([]);
  }
}

test("uploads text and Markdown as named multipart parts with explicit MIME", async ({ page }) => {
  await mockHealth(page);
  await mockResult(page);
  await page.goto("/");
  await page.getByTestId("tab-upload").click();
  await page.getByTestId("upload-file-input").setInputFiles([
    { name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from(pasteText) },
    { name: "brief.md", mimeType: "", buffer: Buffer.from(pasteText) },
  ]);
  await page.getByLabel(/Chủ đề quan tâm/).fill("RAG");
  const [request] = await Promise.all([
    page.waitForRequest("**/api/briefs/stream"),
    page.getByTestId("run-brief-btn").click(),
  ]);
  const contentType = request.headers()["content-type"];
  expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
  const body = request.postDataBuffer();
  expect(body).not.toBeNull();
  const form = await new Response(body?.toString("utf8"), {
    headers: { "Content-Type": contentType },
  }).formData();
  const payload = JSON.parse(String(form.get("request"))) as BriefRequest;
  const fields = payload.inputs.map((input) => {
    if (input.origin_type !== "upload") throw new Error("Expected an upload input");
    return input.file_field;
  });
  expect([...form.keys()]).toEqual(["request", ...fields]);
  expect(new Set(fields).size).toBe(2);
  expect(fields.map((field) => {
    const part = form.get(field) as File;
    return [part.name, part.type];
  })).toEqual([["brief.txt", "text/plain"], ["brief.md", "text/markdown"]]);
  await expect(page.getByTestId("claim-cl_supported")).toBeVisible();
});

for (const error of ["byok_required", "pipeline_error"] as const) {
  test(`shows the Vietnamese ${error} banner without rendering a fallback result`, async ({ page }) => {
    await mockHealth(page);
    if (error === "byok_required") {
      await page.route("**/api/briefs/stream", (route) => route.fulfill({ status: 400, json: byokError }));
    } else {
      await mockResult(page, failedSse());
    }
    await page.goto("/");
    await fillPaste(page);
    await page.getByTestId("run-brief-btn").click();
    const banner = page.getByTestId("error-banner");
    await expect(banner).toContainText("Không thể hoàn tất bản tin");
    await expect(banner).toContainText(error);
    await expect(banner).toContainText(error === "byok_required" ? /khóa API/i : /kiểm chứng/i);
    await expect(page.getByRole("region", { name: "Kết quả kiểm chứng và nguồn đối chiếu" })).toHaveCount(0);
    await expect(page.getByTestId("run-brief-btn")).toBeEnabled();
    await expectNoHorizontalOverflow(page);
    if (error === "byok_required") {
      await banner.scrollIntoViewIfNeeded();
      await capture(page, "error");
    }
  });
}

async function withOpenStream(page: Page, check: (isDisconnected: () => boolean) => Promise<void>) {
  let disconnected = false;
  const server = createServer((_request, response) => {
    response.on("close", () => { disconnected = true; });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(runningSse());
  });
  await new Promise<void>((resolve, reject) =>
    server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing SSE server address");
  try {
    await mockHealth(page);
    await page.route("**/api/briefs/stream", (route) => route.continue({
      url: `http://127.0.0.1:${address.port}/api/briefs/stream`,
    }));
    await page.goto("/");
    await fillPaste(page);
    await page.getByTestId("run-brief-btn").click();
    await expect(page.getByTestId("step-verifier")).toHaveAttribute("data-status", "running");
    await check(() => disconnected);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function cancelRun(page: Page) {
  await page.getByRole("button", { name: "Hủy", exact: true }).click();
  await expect(page.getByTestId("cancelled-banner")).toContainText("Đã hủy tiến trình kiểm chứng");
}

test("Hủy closes an open SSE connection and shows a neutral state", async ({ page }) => {
  await withOpenStream(page, async (isDisconnected) => {
    await page.getByTestId("step-verifier").scrollIntoViewIfNeeded();
    await capture(page, "running");
    await cancelRun(page);
    await expect(page.getByTestId("error-banner")).toHaveCount(0);
    await expect(page.getByTestId("export-copy-md")).toHaveCount(0);
    await expect(page.getByTestId("run-brief-btn")).toBeEnabled();
    await expect.poll(isDisconnected).toBe(true);
  });
});

test("reduced motion leaves stepper styles static and still reveals the cited sentence", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await withOpenStream(page, async () => {
    const stepper = page.getByTestId("pipeline-stepper");
    expect(await stepper.evaluate((element) =>
      [element, ...element.querySelectorAll("*")].every((child) => {
        const style = getComputedStyle(child);
        return style.animationName === "none"
          && (style.transitionProperty === "none" || style.transitionDuration === "0s");
      }),
    )).toBe(true);
    await cancelRun(page);
  });

  await mockResult(page);
  await page.getByTestId("run-brief-btn").click();
  const supported = makeResult().items[0].claims[0];
  await citation(page, supported.id, supported.evidence[0]).click();
  await expectActiveSentence(page, supported.evidence[0]);
});

for (const devMode of [false, true]) {
  test(`developer and annotation controls require dev_mode (${devMode})`, async ({ page }) => {
    await mockHealth(page, devMode);
    await mockResult(page);
    await page.route("**/api/dev/annotations?*", (route) => route.fulfill({ json: [] }));
    await page.goto("/");
    await fillPaste(page);
    await page.getByTestId("run-brief-btn").click();
    await expect(page.getByTestId("claim-cl_supported")).toBeVisible();
    for (const id of ["dev-options-panel", "dev-annotations-panel"]) {
      const panel = page.getByTestId(id);
      if (devMode) await expect(panel).toBeVisible();
      else await expect(panel).toHaveCount(0);
    }
  });
}
