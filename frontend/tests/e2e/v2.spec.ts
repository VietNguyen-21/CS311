import { expect, test } from "@playwright/test";
import type { BriefRequest } from "../../src/api/types.ts";
import { makeResult, pasteText, sseForResult } from "../fixtures.ts";
import {
  capture, expectMobileTargets, expectNoHorizontalOverflow, gotoWorkbench, mockHealth, mockResult,
  expectContrast, openByok, openMobileRail, railClick, usePageChecks,
} from "./workbench.ts";

usePageChecks(test);

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    test("filter chips show exactly one row, count the overflow, and expand in place", async ({ page }) => {
      await mockHealth(page);
      await gotoWorkbench(page, theme);
      await page.getByTestId("interest-filter-btn").click();
      await page.getByTestId("interest-other-checkbox").click();
      const draft = page.getByTestId("interest-other-input");
      for (const label of ["đánh giá", "truy xuất", "nguồn gốc"]) {
        await draft.fill((label + " trích dẫn kiểm chứng ").repeat(4).trim().slice(0, 100));
        await page.getByTestId("interest-other-add-btn").click();
      }
      await page.getByTestId("interest-popover-close").click();

      const chips = page.getByTestId("filter-chips-box");
      const toggle = page.getByTestId("toggle-filter-chips-btn");
      const boxes = () => chips.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const items = [...element.querySelectorAll(".topic-chip")].map((chip) => {
          const row = chip.getBoundingClientRect();
          return {
            top: row.top - bounds.top,
            height: row.height,
            inBounds: row.bottom <= bounds.bottom + 0.1 && row.right <= bounds.right + 0.1,
          };
        });
        return { height: bounds.height, items };
      });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      const collapsed = await boxes();
      const visible = collapsed.items.filter((item) => item.inBounds);
      const hidden = collapsed.items.length - visible.length;
      expect(hidden).toBeGreaterThan(0);
      expect(visible.length).toBeGreaterThan(0);
      expect(visible.every((item) => Math.abs(item.top) < 0.1)).toBe(true);
      expect(collapsed.height).toBeCloseTo(Math.max(...visible.map((item) => item.height)), 1);
      await expect(toggle).toHaveText("+" + hidden);
      await expect(chips.locator(".topic-chip[inert]")).toHaveCount(hidden);
      await expectNoHorizontalOverflow(page);
      const motion = await chips.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          duration: Number.parseFloat(style.transitionDuration) * 1000,
          easing: style.transitionTimingFunction,
          property: style.transitionProperty,
        };
      });
      expect(motion.property).toBe("height");
      expect(motion.duration).toBeGreaterThanOrEqual(360);
      expect(motion.duration).toBeLessThanOrEqual(480);
      expect(motion.easing).toBe("cubic-bezier(0.22, 1, 0.36, 1)");

      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect.poll(async () => (await boxes()).items.every((item) => item.inBounds)).toBe(true);
      expect((await boxes()).height).toBeGreaterThan(collapsed.height);
      await expect(chips.locator(".topic-chip[inert]")).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      await page.emulateMedia({ reducedMotion: "reduce" });
      await toggle.click();
      await expect(toggle).toHaveText("+" + hidden);
      expect((await boxes()).height).toBeCloseTo(collapsed.height, 1);
      expect(await chips.evaluate((element) => element.getAnimations().length)).toBe(0);
      await expectNoHorizontalOverflow(page);
    });

    test("submits followed source descriptors, applies both filters and keeps history in this tab", async ({ page }) => {
      await mockHealth(page);
      const result = makeResult();
      const change = "<img src=x> thay đổi RAG";
      const background = "<script>prior revision</script>";
      result.items[0].what_changed = change;
      result.items[0].background = [{ title: background, summary: "Đánh giá trước đó" }];
      await mockResult(page, sseForResult(result));
      await gotoWorkbench(page, theme);
      const checkUserInputs = async () => expect(page.locator("textarea, input[type=file]")).toHaveCount(0);
      await checkUserInputs();

      const chips = page.getByTestId("filter-chips-box");
      const expand = page.getByTestId("toggle-filter-chips-btn");
      await expect(chips).toBeVisible();
      for (const [kind, preset, custom] of [
        ["interest", "FastAPI", "Evidence retrieval"],
        ["exclude", "marketing", "Sponsored benchmarks"],
      ]) {
        await page.getByTestId(kind + "-filter-btn").click();
        await expect(page.getByTestId(kind + "-popover")).toBeVisible();
        await page.getByTestId(kind + "-preset-" + preset).click();
        await page.getByTestId(kind + "-other-checkbox").click();
        await page.getByTestId(kind + "-other-input").fill(custom);
        await page.getByTestId(kind + "-other-add-btn").click();
        await page.getByTestId(kind + "-popover-close").click();
      }
      if (await expand.count()) {
        await expand.click();
        await expect(expand).toHaveAttribute("aria-expanded", "true");
      }
      await expect(chips).toContainText("Evidence retrieval");
      await expect(chips).toContainText("Sponsored benchmarks");
      await expect(chips).toBeVisible();

      await railClick(page, "rail-nav-sources");
      await checkUserInputs();
      await page.getByTestId("custom-source-url-input").fill("https://example.test/news/feed.xml");
      await page.getByTestId("add-source-submit-btn").click();
      await expect(page.getByTestId("sources-grid")).toContainText("example.test");
      await railClick(page, "rail-nav-brief");
      const [request] = await Promise.all([
        page.waitForRequest("**/api/briefs/stream"),
        page.getByTestId("synthesize-btn").click(),
      ]);
      const payload = request.postDataJSON() as BriefRequest;
      expect(payload.profile.interests).toEqual(expect.arrayContaining(["FastAPI", "Evidence retrieval"]));
      expect(payload.profile.excluded_topics).toEqual(expect.arrayContaining(["marketing", "Sponsored benchmarks"]));
      expect(payload.inputs).toEqual([{
        origin_type: "web", crawl: "fetch",
        sources: expect.arrayContaining([
          expect.objectContaining({ kind: "rss", locator: "https://example.test/news/feed.xml" }),
          expect.objectContaining({ kind: "arxiv", locator: "cs.CL" }),
        ]),
      }]);
      const context = page.getByTestId("what-changed-item_a_paste");
      await expect(context).toContainText("Bối cảnh thay đổi");
      await expect(context).toContainText(change);
      await expect(context).toContainText(background);
      await expect(context.locator("img, script")).toHaveCount(0);

      await railClick(page, "rail-nav-profile");
      await page.getByTestId("profile-tab-history").click();
      await checkUserInputs();
      await expect(page.getByTestId("session-history-list")).toBeVisible();
      const record = page.getByTestId("history-item-" + result.run_id);
      await expect(record).toBeVisible();
      await page.getByTestId("history-restore-" + result.run_id).click();
      await expect(context).toBeVisible();
      await page.reload();
      await railClick(page, "rail-nav-profile");
      await page.getByTestId("profile-tab-history").click();
      await expect(page.getByTestId("session-history-empty")).toBeVisible();
      await expect(page.getByTestId("history-item-" + result.run_id)).toHaveCount(0);
    });

    test("localizes every BYOK probe outcome and keeps the draft key in memory", async ({ page, context }) => {
      await mockHealth(page);
      const fixtures = [
        [{ ok: true, provider_host: "example.test", model: "test-model", model_listed: true }, "Kết nối thành công"],
        [{ ok: false, reason: "auth_failed" }, "Xác thực thất bại"],
        [{ ok: false, reason: "not_found" }, "Không tìm thấy đường dẫn /models"],
        [{ ok: false, reason: "unreachable" }, "Không thể kết nối tới máy chủ"],
        [{ ok: false, reason: "timeout" }, "Hết thời gian chờ"],
        [{ ok: false, reason: "bad_response" }, "trả về phản hồi không hợp lệ"],
      ] as const;
      let responseIndex = 0;
      await page.route("**/api/byok/probe", (route) => route.fulfill({
        json: { ...fixtures[responseIndex++][0], latency_ms: 42 },
      }));
      await gotoWorkbench(page, theme);
      await openByok(page);
      const marker = "fixture-probe-key-not-real";
      const input = page.getByTestId("byok-api-key-input");
      await input.fill(marker);
      for (const [, translation] of fixtures) {
        const [request] = await Promise.all([
          page.waitForRequest("**/api/byok/probe"),
          page.getByTestId("byok-probe-btn").click(),
        ]);
        expect(request.method()).toBe("POST");
        expect(request.headers()["x-llm-api-key"]).toBe(marker);
        expect(request.url()).not.toContain(marker);
        expect(request.postData() ?? "").not.toContain(marker);
        await expect(page.getByTestId("byok-probe-status")).toContainText(translation);
        await expect(input).not.toHaveAttribute("value");
      }
      expect(await page.evaluate(() => ({
        local: localStorage.length, session: sessionStorage.length,
      }))).toEqual({ local: 0, session: 0 });
      expect(await context.cookies()).toEqual([]);
      expect(await page.content()).not.toContain(marker);
      expect(page.url()).not.toContain(marker);
    });

    test("Dev Studio uses session runs for annotations, trace and ADLC", async ({ page }) => {
      await mockHealth(page, true);
      const first = makeResult();
      const user = { ...makeResult(), run_id: "run_user_before_dev" };
      first.trace[0].message = "<img src=x> trace text";
      const second = { ...first, run_id: "run_second_dev_fixture" };
      const runs = [user, first, second];
      let served = 0;
      await page.route("**/api/briefs/stream", (route) => route.fulfill({
        contentType: "text/event-stream",
        body: sseForResult(runs[served++]),
      }));
      await page.route("**/api/dev/annotations**", (route) => route.request().method() === "POST"
        ? route.fulfill({ status: 201, json: { id: "ann_fixture" } })
        : route.fulfill({ json: [] }));
      await gotoWorkbench(page, theme);
      await page.getByTestId("synthesize-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await railClick(page, "dev-studio-btn");
      await expect(page.locator("html")).toHaveAttribute("data-mode", "dev");
      await expect(page.getByTestId("dev-overrides-panel")).toBeVisible();
      await capture(page, "dev-overrides");
      await page.getByTestId("dev-tab-adlc").click();
      await expect(page.getByTestId("dev-adlc-empty")).toBeVisible();
      await page.getByTestId("dev-tab-inputs").click();
      await page.locator("#paste-single-text").fill(pasteText);
      for (let run = 0; run < 2; run += 1) {
        await page.getByTestId("dev-submit-inputs-btn").click();
        await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      }
      await page.getByTestId("dev-tab-trace").click();
      const trace = page.getByTestId("dev-trace-pre");
      await expect(trace).toContainText(second.run_id);
      await expect(trace).toContainText(first.trace[0].message);
      await expect(trace.locator("img")).toHaveCount(0);
      await page.getByTestId("dev-tab-adlc").click();
      const dashboard = page.getByTestId("dev-adlc-panel");
      await expect(dashboard).toContainText("2 lượt chạy");
      await expect(dashboard).toContainText("Supported: 4 (67%)");
      await expect(dashboard).toContainText("Contradicted: 2");
      await expect(dashboard).toContainText("Avg Latency: 250 ms");
      await capture(page, "dev-adlc");
      await page.getByTestId("dev-tab-annotations").click();
      await expect(page.getByTestId("dev-ann-claim-select")).toBeVisible();
      await page.getByTestId("dev-ann-note-input").fill("Kiểm tra nhãn");
      await page.getByTestId("dev-ann-quick-correct").click();
      const [annotation] = await Promise.all([
        page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/dev/annotations")),
        page.getByTestId("dev-ann-save-btn").click(),
      ]);
      expect(annotation.postDataJSON()).toMatchObject({ run_id: second.run_id, label: "correct" });
      await page.getByTestId("dev-exit-btn").click();
      await expect(page.getByTestId("dev-studio-workspace")).toHaveCount(0);
    });

    test("scenic switch goes both ways and glass filters stay on floating layers", async ({ page }) => {
      await mockHealth(page);
      await gotoWorkbench(page, theme);
      const other = theme === "light" ? "dark" : "light";
      for (const next of [other, theme]) {
        await railClick(page, "theme-switch-btn");
        await expect(page.locator("html")).toHaveAttribute("data-theme", next);
        await expect(page.locator(".scenic-pill")).toHaveClass(next === "dark" ? /anim-to-night/ : /anim-to-day/);
        if (page.viewportSize()!.width === 390) {
          await page.getByTestId("mobile-backdrop").click({ position: { x: 365, y: 25 } });
        }
        await expect(page.locator(".scenic-pill")).not.toHaveClass(/anim-to-(night|day)/);
      }
      await expectContrast(page.getByTestId("topbar-eyebrow").locator("span").first());
      await expectContrast(page.getByTestId("interest-filter-btn"));
      const glassViolations = () => page.evaluate(() =>
        [...document.querySelectorAll("*")].filter((node) => {
          const style = getComputedStyle(node);
          return (style.backdropFilter !== "none" && !node.matches(".left-rail, .modal, .filter-popover"))
            || (node.matches(".ambient-orb") && style.filter.includes("blur("));
        }).map((node) => node.getAttribute("class") ?? node.tagName),
      );
      await page.getByTestId("interest-filter-btn").click();
      expect(await glassViolations()).toEqual([]);
      await page.getByTestId("interest-popover-close").click();
      await openByok(page);
      expect(await glassViolations()).toEqual([]);
    });

    test("desktop rail and digest indicator move without shifting icons or jumping to the first tab", async ({ page }) => {
      test.skip(page.viewportSize()!.width < 900, "The mobile rail uses a drawer");
      await mockHealth(page);
      await mockResult(page);
      await gotoWorkbench(page, theme);
      const rail = page.getByTestId("left-rail");
      await expect(rail).toHaveCSS("width", "256px");
      await capture(page, "rail-expanded");
      for (const [clickId, width] of [["rail-collapse-btn", 72], ["rail-brand-trigger", 256]] as const) {
        const samples = await rail.evaluate(async (element, action) => {
          const trigger = element.querySelector<HTMLButtonElement>('[data-testid="' + action + '"]')!;
          const icons = [...element.querySelectorAll(".rail-item svg")];
          const frame = () => ({
            width: element.getBoundingClientRect().width,
            x: icons.map((icon) => icon.getBoundingClientRect().x),
          });
          const values = [frame()];
          trigger.click();
          for (let i = 0; i < 32; i += 1) {
            await new Promise(requestAnimationFrame);
            values.push(frame());
          }
          return values;
        }, clickId);
        expect(samples.at(-1)?.width).toBeCloseTo(width, 0);
        expect(samples.some((sample) => sample.width > 73 && sample.width < 255)).toBe(true);
        expect(samples.every((sample) => sample.x.every((x, i) => x === samples[0].x[i]))).toBe(true);
        if (width === 72) {
          await expect(page.getByTestId("rail-collapse-btn")).toBeHidden();
          await capture(page, "rail-collapsed");
        }
      }

      await page.getByTestId("synthesize-btn").click();
      const tabs = page.getByTestId("digest-filter-tabs");
      await page.getByTestId("digest-tab-contradicted").click();
      const positions = await tabs.evaluate(async (element) => {
        const indicator = element.querySelector(".subtab-indicator")!;
        const start = element.querySelector('[data-testid="digest-tab-contradicted"]')!;
        const target = element.querySelector<HTMLButtonElement>('[data-testid="digest-tab-in-profile"]')!;
        const x = (node: Element) => node.getBoundingClientRect().x;
        for (let i = 0; i < 60 && Math.abs(x(indicator) - x(start)) > 1; i += 1) {
          await new Promise(requestAnimationFrame);
        }
        const samples = [x(indicator)];
        target.click();
        for (let i = 0; i < 32; i += 1) {
          await new Promise(requestAnimationFrame);
          samples.push(x(indicator));
        }
        return { samples, target: x(target) };
      });
      const { samples, target } = positions;
      expect(samples.at(-1)).toBeCloseTo(target, 0);
      expect(samples.some((x) => x > samples[0] + 1 && x < target - 1)).toBe(true);
      expect(samples.slice(1).every((x, i) => x >= samples[i] - 0.1 && x <= target + 0.1)).toBe(true);
    });

    test("all mobile controls meet 44 by 44 pixels across User UI and Dev Studio (FE-20)", async ({ page }) => {
      test.skip(page.viewportSize()!.width !== 390, "Mobile hit targets");
      await mockHealth(page, true);
      await mockResult(page);
      await page.route("**/api/dev/annotations**", (route) => route.fulfill({ json: [] }));
      await gotoWorkbench(page, theme);
      await expectMobileTargets(page.locator(".topbar"));
      await openMobileRail(page);
      await expectMobileTargets(page.getByTestId("left-rail"));
      await capture(page, "rail-open");
      await page.getByTestId("mobile-backdrop").click({ position: { x: 365, y: 25 } });
      await capture(page, "rail-closed");
      await expectMobileTargets(page.getByTestId("edition-filter-bar"));
      await page.getByTestId("interest-filter-btn").click();
      await page.getByTestId("interest-other-checkbox").click();
      await expectMobileTargets(page.getByTestId("interest-popover"));
      await page.getByTestId("interest-popover-close").click();
      await page.getByTestId("exclude-filter-btn").click();
      await page.getByTestId("exclude-other-checkbox").click();
      await expectMobileTargets(page.getByTestId("exclude-popover"));
      await page.getByTestId("exclude-popover-close").click();
      await openByok(page);
      await expectMobileTargets(page.getByTestId("byok-modal"));
      await page.getByTestId("byok-close-btn").click();

      await railClick(page, "rail-nav-sources");
      await expectMobileTargets(page.getByTestId("sources-view"));
      await railClick(page, "rail-nav-brief");
      await page.getByTestId("synthesize-btn").click();
      await page.getByTestId("toggle-filter-chips-btn").click();
      await expectMobileTargets(page.getByTestId("filter-chips-box"));
      await page.getByTestId("contradicted-toggle-item_a_web").click();
      await expectMobileTargets(page.getByTestId("split-workbench"));
      await page.getByTestId("mobile-pane-source").click();
      await page.getByTestId("source-tab-a_web").click();
      await expect(page.getByTestId("source-pane-external-link")).toBeVisible();
      await expectMobileTargets(page.getByTestId("source-pane"));

      await railClick(page, "dev-studio-btn");
      const studio = page.getByTestId("dev-studio-workspace");
      await expectMobileTargets(studio);
      await page.getByTestId("dev-tab-annotations").click();
      await page.getByTestId("dev-quick-run-btn").click();
      await expect(page.getByTestId("dev-ann-claim-select")).toBeVisible();
      await expectMobileTargets(page.getByTestId("dev-annotations-panel"));
      await page.getByTestId("dev-tab-inputs").click();
      const composer = page.getByTestId("dev-inputs-composer");
      await page.getByTestId("paste-mode-articles").click();
      await page.getByTestId("add-article-btn").click();
      await expectMobileTargets(composer);
      await page.getByTestId("paste-mode-text").click();
      for (const input of ["paste", "upload", "web"]) {
        await page.getByTestId("dev-tab-" + input).click();
        if (input === "upload") {
          await page.getByTestId("upload-file-input").setInputFiles({
            name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from(pasteText),
          });
        }
        await expectMobileTargets(composer);
      }
    });
  });
}
