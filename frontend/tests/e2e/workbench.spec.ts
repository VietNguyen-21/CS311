import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { BriefRequest, BriefResult } from "../../src/api/types.ts";
import {
  encodeFrames,
  failedSse,
  LONG_UNBROKEN_TOKEN,
  makeLongTokenResult,
  makeManySourcesResult,
  makeResult,
  pasteText,
  runningSse,
  sseForResult,
} from "../fixtures.ts";
import {
  capture, citation, expandStepper, expectActiveSentence, expectMobileTargets,
  expectContrast, expectNoHorizontalOverflow, gotoWorkbench, insideSourceViewport, mockHealth, mockResult,
  openByok, openDevInputs, railClick, sourceSentence, usePageChecks,
} from "./workbench.ts";

import type { Theme } from "./workbench.ts";

usePageChecks(test);

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    test("synthesize followed sources, follow supported and contradicted citations, and export the verified brief", async ({ page, context }) => {
      await mockHealth(page);
      await mockResult(page);
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await gotoWorkbench(page, theme);
      const empty = page.getByTestId("empty-state");
      await expect(empty).toBeVisible();
      await empty.scrollIntoViewIfNeeded();
      await expectNoHorizontalOverflow(page);
      await capture(page, "empty");
      await page.getByTestId("synthesize-btn").click();

      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await expandStepper(page);
      await expect(page.getByTestId("step-finalize")).toHaveAttribute("data-status", "ok");
      await expect(page.getByTestId("step-finalize")).toContainText("33 ms");
      await expect(page.getByTestId("step-verifier")).toContainText("41 ms");
      await expect(page.getByTestId("pipeline-stepper")).toContainText("content_too_short");
      await expect(page.getByText("Mở rộng từ bộ lọc")).toBeVisible();
      await expectNoHorizontalOverflow(page);

      const result = makeResult();
      const supported = result.items[0].claims[0];
      const evidence = supported.evidence[0];
      const mobile = page.viewportSize()!.width < 1024;
      if (mobile) {
        await expect(page.getByTestId("mobile-pane-digest")).toHaveAttribute("aria-selected", "true");
        await page.getByTestId("mobile-pane-digest").scrollIntoViewIfNeeded();
        await capture(page, "mobile-tabs");
      } else {
        expect(await insideSourceViewport(sourceSentence(page, evidence))).toBe(false);
        await expect(page.getByTestId("mobile-pane-source")).toBeHidden();
      }

      await citation(page, supported.id, evidence).click();
      if (mobile) {
        await expect(page.getByTestId("mobile-pane-source")).toHaveAttribute("aria-selected", "true");
      }
      await expectActiveSentence(page, evidence);
      await expectNoHorizontalOverflow(page);
      await capture(page, "result-active-citation");

      if (mobile) await page.getByTestId("mobile-pane-digest").click();
      await page.getByTestId("contradicted-toggle-item_a_web").click();
      const contradicted = result.items[1].contradicted_claims[0];
      const contradiction = contradicted.evidence[0];
      await citation(page, contradicted.id, contradiction).click();
      await expect(page.getByTestId("source-pane").getByRole("heading", { name: "Báo cáo hiệu năng" })).toBeVisible();
      await expectActiveSentence(page, contradiction);

      await page.getByTestId("export-copy-md").click();
      await expect(page.getByTestId("export-copy-md")).toContainText("Đã sao chép");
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
      await mockHealth(page, true);
      await mockResult(page);
      await gotoWorkbench(page, theme);
      await openDevInputs(page);
      await page.getByTestId("dev-tab-upload").click();
      await page.getByTestId("upload-file-input").setInputFiles([
        { name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from(pasteText) },
        { name: "brief.md", mimeType: "", buffer: Buffer.from(pasteText) },
      ]);
      const [request] = await Promise.all([
        page.waitForRequest("**/api/briefs/stream"),
        page.getByTestId("dev-submit-inputs-btn").click(),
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
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      await openDevInputs(page);
      const uploadTab = page.getByTestId("dev-tab-upload");
      await uploadTab.click();
      await expect(uploadTab).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Chọn tệp từ máy tính" })).toBeFocused();
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("button", { name: "Chọn tệp từ máy tính" }).press("Enter"),
      ]);
      const input = page.getByTestId("upload-file-input");
      await expect(input).toHaveAccessibleName(/tệp/i);
      expect(await chooser.element().getAttribute("id")).toBe("upload-file-input");
    });

    for (const error of ["byok_required", "pipeline_error"] as const) {
      test(`shows the Vietnamese ${error} banner without rendering a fallback result`, async ({ page }) => {
        await mockHealth(page);
        if (error === "byok_required") {
          await mockResult(page, encodeFrames([
            ["error", { error: { code: "byok_required", message: "", stage: "ingest" } }],
            ["done", { status: "failed", duration_ms: 12 }],
          ]));
        } else {
          await mockResult(page, failedSse());
        }
        await gotoWorkbench(page, theme);
        await page.getByTestId("synthesize-btn").click();
        const banner = page.getByTestId("error-banner");
        await expect(banner).toContainText("Không thể hoàn tất bản tin");
        await expect(banner).toContainText(error);
        await expect(banner).toContainText(error === "byok_required" ? /liên hệ quản trị viên/i : /kiểm chứng/i);
        await expect(page.getByTestId("split-workbench")).toHaveCount(0);
        await expect(page.getByTestId("synthesize-btn")).toBeEnabled();
        await expectNoHorizontalOverflow(page);
        if (error === "byok_required") {
          await expect(banner).not.toContainText(/khóa API|Base URL|mã mô hình/i);
          await banner.scrollIntoViewIfNeeded();
          await capture(page, "error");
        }
      });
    }

    async function withOpenStream(page: Page, theme: Theme, check: (isDisconnected: () => boolean) => Promise<void>) {
      let disconnected = false;
      const server = createServer((_request, response) => {
        response.on("close", () => { disconnected = !response.writableEnded; });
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
        await gotoWorkbench(page, theme);
        await page.getByTestId("synthesize-btn").click();
        await expect(page.getByTestId("step-verifier")).toHaveAttribute("data-status", "running");
        await check(() => disconnected);
      } finally {
        if (await page.getByTestId("cancel-run-btn").isVisible()) await cancelRun(page);
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    async function cancelRun(page: Page) {
      await page.getByTestId("cancel-run-btn").click();
      await expect(page.getByTestId("cancelled-banner")).toContainText("Đã hủy tiến trình kiểm chứng");
    }

    test("Hủy closes an open SSE connection and shows a neutral state", async ({ page }) => {
      await withOpenStream(page, theme, async (isDisconnected) => {
        if ((page.viewportSize()?.width ?? 1440) < 640) {
          await expectMobileTargets(page.getByTestId("edition-filter-bar"));
        }
        await page.getByTestId("step-verifier").scrollIntoViewIfNeeded();
        await capture(page, "running");
        await cancelRun(page);
        const stepper = page.getByTestId("pipeline-stepper");
        await expect(stepper.locator('[data-status="running"], .animate-spin')).toHaveCount(0);
        await expect(stepper).not.toContainText(/đang chạy/i);
        await expect(page.getByTestId("error-banner")).toHaveCount(0);
        await expect(page.getByTestId("export-copy-md")).toHaveCount(0);
        await expect(page.getByTestId("synthesize-btn")).toBeEnabled();
        await expect.poll(isDisconnected).toBe(true);
      });
    });

    test("reduced motion leaves stepper styles static and still reveals the cited sentence", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await withOpenStream(page, theme, async () => {
        expect(await page.evaluate(() => document.getAnimations().filter((motion) => motion.playState === "running").length)).toBe(0);
        await cancelRun(page);
      });

      await mockResult(page);
      await page.getByTestId("synthesize-btn").click();
      const supported = makeResult().items[0].claims[0];
      await citation(page, supported.id, supported.evidence[0]).click();
      await expectActiveSentence(page, supported.evidence[0]);
      expect(await page.evaluate(() => document.getAnimations().filter((motion) => motion.playState === "running").length)).toBe(0);
    });

    for (const devMode of [false, true]) {
      test(`developer and annotation controls require dev_mode (${devMode})`, async ({ page }) => {
        await mockHealth(page, devMode);
        await mockResult(page);
        await page.route("**/api/dev/annotations?*", (route) => route.fulfill({ json: [] }));
        await gotoWorkbench(page, theme);
        await page.getByTestId("synthesize-btn").click();
        await expect(page.getByTestId("claim-cl_supported")).toBeVisible();
        if (devMode) {
          await railClick(page, "dev-studio-btn");
          await expect(page.getByTestId("dev-overrides-panel")).toBeVisible();
          await page.getByTestId("dev-tab-annotations").click();
          await expect(page.getByTestId("dev-ann-claim-select")).toHaveCount(0);
          await page.getByTestId("dev-quick-run-btn").click();
          await expect(page.getByTestId("dev-ann-claim-select")).toBeVisible();
        } else {
          await expect(page.getByTestId("dev-studio-btn")).toHaveCount(0);
          await expect(page.getByTestId("dev-studio-workspace")).toHaveCount(0);
        }
      });
    }

    test("20-source result keeps source selector bounded and active cited sentence readable (FE-02)", async ({ page }) => {
      const many = makeManySourcesResult(20);
      await mockHealth(page);
      await mockResult(page, sseForResult(many));
      await gotoWorkbench(page, theme);
      await page.getByTestId("synthesize-btn").click();

      const targetItem = many.items[17];
      const targetClaim = targetItem.claims[0];
      const targetEvidence = targetClaim.evidence[0];
      await expect(citation(page, targetClaim.id, targetEvidence)).toBeVisible();
      await citation(page, targetClaim.id, targetEvidence).click();

      await expectActiveSentence(page, targetEvidence);

      const sourceTablist = page.getByTestId("source-switcher");
      await expect(sourceTablist).toHaveCSS("color-scheme", theme);
      await expect(sourceTablist).not.toHaveCSS("scrollbar-color", "auto");
      await expect(sourceTablist).toHaveCSS("scrollbar-width", "thin");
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
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);

      const studioOpener = page.getByTestId("dev-byok-btn");
      await openByok(page);
      const modal = page.getByTestId("byok-modal");
      await expect(modal).toBeVisible();
      expect(await modal.evaluate((el) => el.tagName)).toBe("DIALOG");
      await expect(page.getByTestId("byok-api-key-input")).toBeVisible();

      // Two Shift+Tabs must keep focus strictly inside the dialog (not behind it)
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      const focusInsideAfterShiftTab = await modal.evaluate((el) => el.contains(document.activeElement));
      expect(focusInsideAfterShiftTab).toBe(true);

      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(studioOpener).toBeFocused();

      // Open from the Dev Studio Web tab and restore focus to that opener.
      await page.getByTestId("dev-tab-inputs").click();
      await page.getByTestId("dev-tab-web").click();
      const webByokBtn = page.getByRole("button", { name: "Mở cấu hình BYOK" });
      await webByokBtn.click();
      await expect(modal).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(modal).toHaveCount(0);
      await expect(webByokBtn).toBeFocused();
    });

    test("Studio BYOK key stays out of HTML, browser storage, cookies, and URL (FE-01)", async ({ page, context }) => {
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      const marker = "fixture-key-for-test-only";
      const key = page.getByTestId("byok-api-key-input");
      const hasValueAttribute = () => key.evaluate((input) => input.hasAttribute("value"));
      const hasMarker = () => key.evaluate((input: HTMLInputElement, expected) => input.value === expected, marker);

      await openByok(page);
      await key.pressSequentially(marker);
      expect(await hasValueAttribute()).toBe(false);
      await page.getByTestId("byok-save-btn").click();
      await expect(key).toHaveCount(0);
      await openByok(page);
      expect(await hasMarker()).toBe(true);
      expect(await hasValueAttribute()).toBe(false);
      await page.getByRole("button", { name: "Hiện API Key" }).click();
      expect(await hasMarker()).toBe(true);
      expect(await hasValueAttribute()).toBe(false);
      expect(await page.content()).not.toContain(marker);
      expect(page.url()).not.toContain(marker);
      expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
      expect(await context.cookies()).toEqual([]);
      await page.getByTestId("byok-clear-btn").click();
      await expect(key).toHaveCount(0);
      await page.getByTestId("engine-option-byok").click();
      await expect(key).toHaveValue("");
      expect(await hasValueAttribute()).toBe(false);
    });

    test("120-character unbroken tokens wrap inside their own containers without clipping (FE-11)", async ({ page }) => {
      const longResult = makeLongTokenResult();
      await mockHealth(page);
      await mockResult(page, sseForResult(longResult));
      await gotoWorkbench(page, theme);
      await page.getByTestId("synthesize-btn").click();

      const itemCard = page.getByTestId(`digest-item-${longResult.items[0].id}`);
      await expect(itemCard).toBeVisible();
      await page.getByTestId(`contradicted-toggle-${longResult.items[0].id}`).click();

      const digestOverflow = await itemCard.evaluate((card, token) => {
        const targets = [
          card.querySelector("h2"),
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
          ...Array.from(pane.querySelectorAll(".sentence-text")).filter((el) => el.textContent?.includes(token)),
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

    test("enabled Web BYOK action meets 4.5:1 composited contrast (FE-18)", async ({ page }) => {
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      await openDevInputs(page);
      await page.getByTestId("dev-tab-web").click();
      await expect(page.getByRole("radio", { name: /Trích xuất bằng LLM/ })).toBeDisabled();
      const opener = page.getByRole("button", { name: "Mở cấu hình BYOK" });
      await expect(opener).toBeEnabled();
      await expect(page.getByTestId("dev-studio-workspace")).toHaveCSS("opacity", "1");
      await expectContrast(opener);
    });

    test("placeholder text meets WCAG AA 4.5:1 composited contrast (FE-13)", async ({ page }) => {
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);

      await openDevInputs(page);
      await expect(page.getByTestId("dev-studio-workspace")).toHaveCSS("opacity", "1");
      for (const selector of ["#paste-single-text", "#dev-interests-input", "#dev-excluded-input"]) {
        await expectContrast(page.locator(selector), "::placeholder");
      }

      await openByok(page);
      await expect(page.getByTestId("byok-modal").locator(".modal-card")).toHaveCSS("opacity", "1");
      for (const selector of ["#byok-api-key", "#byok-base-url", "#byok-model"]) {
        await expectContrast(page.locator(selector), "::placeholder");
      }
    });
  });
}
