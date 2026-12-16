import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import type { BriefRequest, BriefResult } from "../../src/api/types.ts";
import {
  byokError,
  failedSse,
  health,
  LONG_UNBROKEN_TOKEN,
  makeLongTokenResult,
  makeManySourcesResult,
  makeResult,
  pasteText,
  runningSse,
  sseForResult,
  successfulSse,
} from "../fixtures.ts";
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

async function expectMobileTargets(scope: Locator) {
  await expect(scope).toBeVisible();
  const controls = scope.locator("button, a[href], input:not([type=file]), select, textarea");
  const sizes = await controls.evaluateAll((elements) => elements.map((control) => {
    const target = control.matches("input:is([type=checkbox], [type=radio])")
      ? control.closest("label") ?? control
      : control;
    const { width, height } = target.getBoundingClientRect();
    return {
      control: control.id || control.getAttribute("aria-label") || target.textContent?.trim(),
      width,
      height,
    };
  }));
  expect(sizes.length).toBeGreaterThan(0);
  expect(sizes.filter(({ width, height }) => width < 44 || height < 44)).toEqual([]);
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

test("Tab from Upload reaches the visible picker and Enter opens it (FE-17)", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");
  const uploadTab = page.getByTestId("tab-upload");
  await uploadTab.click();
  await expect(uploadTab).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Chọn tệp từ máy tính" })).toBeFocused();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.keyboard.press("Enter"),
  ]);
  const input = page.getByTestId("upload-file-input");
  await expect(input).toHaveAccessibleName(/tệp/i);
  expect(await chooser.element().getAttribute("id")).toBe("upload-file-input");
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
    if ((page.viewportSize()?.width ?? 1440) < 640) {
      await expectMobileTargets(page.getByRole("region", { name: "Bộ nhập nguồn và hồ sơ" }));
    }
    await page.getByTestId("step-verifier").scrollIntoViewIfNeeded();
    await capture(page, "running");
    await cancelRun(page);
    const stepper = page.getByTestId("pipeline-stepper");
    await expect(stepper.locator('[data-status="running"], .animate-spin')).toHaveCount(0);
    await expect(stepper).not.toContainText(/đang chạy/i);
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

test("20-source result keeps source selector bounded and active cited sentence readable (FE-02)", async ({ page }) => {
  const many = makeManySourcesResult(20);
  await mockHealth(page);
  await mockResult(page, sseForResult(many));
  await page.goto("/");
  await fillPaste(page);
  await page.getByTestId("run-brief-btn").click();

  const targetItem = many.items[17];
  const targetClaim = targetItem.claims[0];
  const targetEvidence = targetClaim.evidence[0];
  await expect(citation(page, targetClaim.id, targetEvidence)).toBeVisible();
  await citation(page, targetClaim.id, targetEvidence).click();

  await expectActiveSentence(page, targetEvidence);

  const sourceTablist = page.locator('aside [role="tablist"]');
  const selectorBox = await sourceTablist.boundingBox();
  expect(selectorBox).not.toBeNull();
  expect(selectorBox!.height).toBeLessThanOrEqual(200);

  const evidencePane = page.getByTestId(`source-${targetEvidence.article_id}`);
  const paneHeight = await evidencePane.evaluate((el) => el.clientHeight);
  const mobile = page.viewportSize()!.width < 1024;
  expect(paneHeight).toBeGreaterThanOrEqual(mobile ? 180 : 300);

  await expectNoHorizontalOverflow(page);
  await capture(page, "20-sources");
});

test("BYOK modal traps focus as a native modal dialog and restores focus to the actual opener (FE-09)", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");

  // Open from Header button
  const headerBtn = page.getByTestId("byok-open-btn");
  await headerBtn.click();
  const modal = page.getByTestId("byok-modal");
  await expect(modal).toBeVisible();
  expect(await modal.evaluate((el) => el.tagName)).toBe("DIALOG");
  await expect(page.locator("#byok-api-key")).toBeFocused();

  // Two Shift+Tabs must keep focus strictly inside the dialog (not behind it)
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  const focusInsideAfterShiftTab = await modal.evaluate((el) => el.contains(document.activeElement));
  expect(focusInsideAfterShiftTab).toBe(true);

  // Escape restores focus to header button
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(headerBtn).toBeFocused();

  // Open from Web tab button -> Escape restores focus to Web tab button
  await page.getByTestId("tab-web").click();
  const webByokBtn = page.getByRole("button", { name: "Mở cấu hình BYOK" });
  await webByokBtn.click();
  await expect(modal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(webByokBtn).toBeFocused();
});

test("BYOK key stays out of the HTML attribute in the production build (FE-01)", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");
  const marker = "fixture-key-for-test-only";
  const opener = page.getByTestId("byok-open-btn");
  const key = page.locator("#byok-api-key");
  const hasValueAttribute = () => key.evaluate((input) => input.hasAttribute("value"));
  const hasMarker = () => key.evaluate((input: HTMLInputElement, expected) => input.value === expected, marker);

  await opener.click();
  await key.pressSequentially(marker);
  expect(await hasValueAttribute()).toBe(false);
  await page.getByTestId("byok-save-btn").click();
  await opener.click();
  expect(await hasMarker()).toBe(true);
  expect(await hasValueAttribute()).toBe(false);
  await page.getByRole("button", { name: "Hiện API Key" }).click();
  expect(await hasMarker()).toBe(true);
  expect(await hasValueAttribute()).toBe(false);
  await page.getByTestId("byok-clear-btn").click();
  expect(await key.evaluate((input: HTMLInputElement) => input.value === "")).toBe(true);
  expect(await hasValueAttribute()).toBe(false);
});

test("120-character unbroken tokens wrap inside their own containers without clipping (FE-11)", async ({ page }) => {
  const longResult = makeLongTokenResult();
  await mockHealth(page);
  await mockResult(page, sseForResult(longResult));
  await page.goto("/");
  await fillPaste(page);
  await page.getByTestId("run-brief-btn").click();

  const itemCard = page.getByTestId(`digest-item-${longResult.items[0].id}`);
  await expect(itemCard).toBeVisible();
  await page.getByTestId(`contradicted-toggle-${longResult.items[0].id}`).click();

  const digestOverflow = await itemCard.evaluate((card, token) => {
    const targets = [
      card.querySelector("h3"),
      ...Array.from(card.querySelectorAll("p, blockquote, span")).filter((el) =>
        el.textContent?.includes(token),
      ),
    ].filter((el): el is HTMLElement => el !== null);
    return targets.map((el) => ({
      tag: el.tagName,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
  }, LONG_UNBROKEN_TOKEN);

  expect(digestOverflow.length).toBeGreaterThanOrEqual(4);
  for (const box of digestOverflow) {
    expect(box.scrollWidth, `${box.tag} overflowed its container`).toBeLessThanOrEqual(box.clientWidth + 1);
  }

  // Also check source pane heading and sentence
  const supported = longResult.items[0].claims[0];
  await citation(page, supported.id, supported.evidence[0]).click();
  const sourcePane = page.getByTestId(`source-${longResult.sources[0].article_id}`);
  await expect(sourcePane).toBeVisible();
  const sourceOverflow = await sourcePane.evaluate((pane, token) => {
    const targets = [
      pane.querySelector("h4"),
      ...Array.from(pane.querySelectorAll("li span")).filter((el) => el.textContent?.includes(token)),
    ].filter((el): el is HTMLElement => el !== null);
    return targets.map((el) => ({
      tag: el.tagName,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
  }, LONG_UNBROKEN_TOKEN);

  expect(sourceOverflow.length).toBeGreaterThanOrEqual(2);
  for (const box of sourceOverflow) {
    expect(box.scrollWidth, `Source ${box.tag} overflowed`).toBeLessThanOrEqual(box.clientWidth + 1);
  }
  await expectNoHorizontalOverflow(page);
});

test("mobile interactive targets meet 44x44 CSS px minimum (FE-12)", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1440) >= 640, "Mobile hit-target check applies to mobile viewport");

  await mockHealth(page, true);
  await mockResult(page);
  await page.route("**/api/dev/annotations?*", (route) => route.fulfill({ json: [] }));
  await page.goto("/");
  const composer = page.getByRole("region", { name: "Bộ nhập nguồn và hồ sơ" });
  await composer.getByRole("button", { name: /Hiện mô tả hồ sơ/ }).click();
  await composer.getByRole("button", { name: /Tùy chọn nhà phát triển/ }).click();
  await expectMobileTargets(composer);

  await page.getByTestId("paste-mode-articles").click();
  await expectMobileTargets(composer);

  await page.getByTestId("tab-upload").click();
  await page.getByTestId("upload-file-input").setInputFiles({
    name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from(pasteText),
  });
  await expectMobileTargets(composer);

  await page.getByTestId("tab-web").click();
  await expectMobileTargets(composer);
  await page.getByRole("button", { name: "Mở cấu hình BYOK" }).click();
  await expectMobileTargets(page.getByRole("dialog"));
  await page.keyboard.press("Escape");

  await page.getByTestId("tab-paste").click();
  await page.getByTestId("paste-mode-text").click();
  await fillPaste(page);
  await page.getByTestId("run-brief-btn").click();
  await expect(page.getByTestId("claim-cl_supported")).toBeVisible();
  await expectMobileTargets(composer);

  await page.getByTestId("contradicted-toggle-item_a_web").click();
  const cards = page.locator('article[data-testid^="digest-item-"]');
  await expect(cards).toHaveCount(makeResult().items.length);
  await expect(cards.getByRole("link")).toHaveCount(1);
  for (const card of await cards.all()) {
    await expectMobileTargets(card);
  }

  await page.getByTestId("mobile-tab-sources").click();
  const sourceTabs = page.locator('aside [role="tablist"]');
  await expect(sourceTabs.getByRole("tab")).toHaveCount(makeResult().sources.length);
  await expectMobileTargets(sourceTabs);
});

test("enabled Web BYOK action meets 4.5:1 composited contrast (FE-18)", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");
  await page.getByTestId("tab-web").click();
  await expect(page.getByRole("radio", { name: /Trích xuất bằng LLM/ })).toBeDisabled();
  const opener = page.getByRole("button", { name: "Mở cấu hình BYOK" });
  await expect(opener).toBeEnabled();
  const contrast = await opener.evaluate((button) => {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    // The first pixel represents the text, the second its background.
    ctx.fillStyle = getComputedStyle(button).color;
    ctx.fillRect(0, 0, 1, 1);
    for (let node: Element | null = button; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(0, 0, 2, 1);
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = `rgb(0 0 0 / ${style.opacity})`;
      ctx.fillRect(0, 0, 2, 1);
    }
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 2, 1);
    const pixels = ctx.getImageData(0, 0, 2, 1).data;
    const luminance = (offset: number) => {
      const [r, g, b] = pixels.slice(offset, offset + 3);
      const linear = (channel: number) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    const text = luminance(0);
    const background = luminance(4);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});

test("placeholder text meets WCAG AA 4.5:1 composited contrast on white (FE-13)", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");

  async function measurePlaceholderContrast(selector: string): Promise<number> {
    return page.locator(selector).evaluate((el) => {
      const style = getComputedStyle(el, "::placeholder");
      const rawColor = style.color;
      const opacity = Number.parseFloat(style.opacity || "1");
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 1, 1);
      ctx.globalAlpha = Number.isNaN(opacity) ? 1 : opacity;
      ctx.fillStyle = rawColor;
      ctx.fillRect(0, 0, 1, 1);
      const [r8, g8, b8] = ctx.getImageData(0, 0, 1, 1).data;
      const lin = (ch: number) => {
        const c = ch / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      const lum = 0.2126 * lin(r8) + 0.7152 * lin(g8) + 0.0722 * lin(b8);
      return (1.0 + 0.05) / (lum + 0.05);
    });
  }

  for (const selector of ["#paste-single-text", "#profile-interests", "#profile-excluded"]) {
    const contrast = await measurePlaceholderContrast(selector);
    expect(contrast, `Placeholder contrast for ${selector}`).toBeGreaterThanOrEqual(4.5);
  }

  await page.getByTestId("byok-open-btn").click();
  for (const selector of ["#byok-api-key", "#byok-base-url", "#byok-model"]) {
    const contrast = await measurePlaceholderContrast(selector);
    expect(contrast, `Placeholder contrast for ${selector}`).toBeGreaterThanOrEqual(4.5);
  }
});
