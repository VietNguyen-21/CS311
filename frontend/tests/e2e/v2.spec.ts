import { expect, test } from "@playwright/test";
import type { BriefRequest } from "../../src/api/types.ts";
import { configuredStudioLlm, encodeFrames, makeResult, pasteText, runningSse, sseForResult } from "../fixtures.ts";
import {
  capture, citation, expectMobileTargets, expectNoHorizontalOverflow, gotoWorkbench, mockHealth, mockResult,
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
      await page.evaluate(async () => { await document.fonts.ready; });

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
        const boxStyle = getComputedStyle(element);
        const extraChip = element.querySelector<HTMLElement>(".topic-chip[inert]") ?? element.querySelector<HTMLElement>(".topic-chip");
        const chipStyle = extraChip ? getComputedStyle(extraChip) : null;
        const chevron = document.querySelector<HTMLElement>(".chips-toggle-chevron");
        const chevronStyle = chevron ? getComputedStyle(chevron) : null;
        return {
          boxProps: boxStyle.transitionProperty.split(",").map((s) => s.trim()),
          chipProps: chipStyle?.transitionProperty.split(",").map((s) => s.trim()) ?? [],
          chipDurations: chipStyle?.transitionDuration.split(",").map((s) => Number.parseFloat(s) * 1000) ?? [],
          chipEasing: chipStyle?.transitionTimingFunction ?? "",
          chevronProps: chevronStyle?.transitionProperty.split(",").map((s) => s.trim()) ?? [],
          chevronDurations: chevronStyle?.transitionDuration.split(",").map((s) => Number.parseFloat(s) * 1000) ?? [],
          chevronEasing: chevronStyle?.transitionTimingFunction ?? "",
        };
      });
      const layoutProps = new Set(["width", "height", "margin", "margin-left", "margin-top", "padding", "padding-top", "padding-bottom"]);
      expect(motion.boxProps.some((prop) => layoutProps.has(prop))).toBe(false);
      expect(motion.chipProps.some((prop) => prop === "transform" || prop === "opacity")).toBe(true);
      expect(motion.chipProps.every((prop) => prop === "transform" || prop === "opacity")).toBe(true);
      for (const duration of [...motion.chipDurations, ...motion.chevronDurations]) {
        expect(duration).toBeGreaterThanOrEqual(360);
        expect(duration).toBeLessThanOrEqual(480);
      }
      expect(motion.chipEasing).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
      expect(motion.chevronProps).toEqual(["transform"]);
      expect(motion.chevronEasing).toBe("cubic-bezier(0.22, 1, 0.36, 1)");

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
      await mockHealth(page, true);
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
      await expect(dashboard).toContainText("Được hỗ trợ (supported): 4 (67%)");
      await expect(dashboard).toContainText("Mâu thuẫn (contradicted): 2");
      await expect(dashboard).toContainText("Độ trễ trung bình: 250 ms");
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
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      const other = theme === "light" ? "dark" : "light";
      for (const next of [other, theme]) {
        await openMobileRail(page);
        const animationClass = await page.getByTestId("theme-switch-btn").evaluate(async (button: HTMLButtonElement) => {
          button.click();
          await Promise.resolve();
          return button.querySelector(".scenic-pill")?.className;
        });
        expect(animationClass).toMatch(next === "dark" ? /anim-to-night/ : /anim-to-day/);
        await expect(page.locator("html")).toHaveAttribute("data-theme", next);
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
          const icons = [...element.querySelectorAll(".rail-item svg, .rail-status-item svg")];
          const frame = () => ({
            width: element.getBoundingClientRect().width,
            x: icons.map((icon) => icon.getBoundingClientRect().x),
          });
          const values = [frame()];
          trigger.click();
          await Promise.resolve();
          const transition = element.getAnimations().find(
            (animation) => animation instanceof CSSTransition && animation.transitionProperty === "width",
          );
          if (!transition?.effect) throw new Error("Rail width transition did not start");
          transition.pause();
          const duration = Number(transition.effect.getComputedTiming().duration);
          for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
            transition.currentTime = fraction * duration;
            values.push(frame());
          }
          transition.finish();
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
      await mockHealth(page, true, configuredStudioLlm);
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
      const byokModal = page.getByTestId("byok-modal");
      await expect(byokModal.locator(".modal-card")).toHaveCSS("opacity", "1");
      await expectMobileTargets(byokModal);
      await page.getByTestId("byok-close-btn").click();
      await page.getByTestId("dev-exit-btn").click();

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
      await page.getByTestId("dev-tab-storage").click();
      await expect(page.getByTestId("storage-reload-btn")).toBeVisible();
      await expectMobileTargets(page.getByTestId("dev-storage-panel"));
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

    test("mobile Dev Studio tabs keep intrinsic width, scroll locally, reveal active tab, and never overlap (FE-24)", async ({ page }) => {
      test.skip(page.viewportSize()!.width !== 390, "Mobile Dev Studio tabs");
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      await railClick(page, "dev-studio-btn");
      await expect(page.getByTestId("dev-studio-tabs")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      const tabsBar = page.getByTestId("dev-studio-tabs");
      const geometry = await tabsBar.evaluate((bar) => {
        const buttons = [...bar.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        const items = buttons.map((btn) => {
          const rect = btn.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(btn);
          const textRect = range.getBoundingClientRect();
          return {
            testId: btn.dataset.testid ?? "",
            clientWidth: btn.clientWidth,
            scrollWidth: btn.scrollWidth,
            left: rect.left,
            right: rect.right,
            textLeft: textRect.left,
            textRight: textRect.right,
            flexShrink: getComputedStyle(btn).flexShrink,
          };
        });
        return {
          barClientWidth: bar.clientWidth,
          barScrollWidth: bar.scrollWidth,
          items,
        };
      });

      expect(geometry.items).toHaveLength(6);
      expect(geometry.barScrollWidth).toBeGreaterThan(geometry.barClientWidth);
      for (const item of geometry.items) {
        expect(item.flexShrink).toBe("0");
        expect(item.scrollWidth, `${item.testId} clipped`).toBeLessThanOrEqual(item.clientWidth + 1);
        expect(item.textLeft, `${item.testId} text left overflow`).toBeGreaterThanOrEqual(item.left - 0.5);
        expect(item.textRight, `${item.testId} text right overflow`).toBeLessThanOrEqual(item.right + 0.5);
      }
      for (let i = 0; i < geometry.items.length - 1; i += 1) {
        expect(geometry.items[i].right, `tabs ${i} and ${i + 1} overlap`).toBeLessThanOrEqual(geometry.items[i + 1].left + 0.5);
        expect(geometry.items[i].textRight, `tab labels ${i} and ${i + 1} overlap`).toBeLessThanOrEqual(geometry.items[i + 1].textLeft + 0.5);
      }

      const tabInBarViewport = (testId: string) => tabsBar.evaluate((bar, id) => {
        const btn = bar.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
        const barRect = bar.getBoundingClientRect();
        const btnRect = btn.getBoundingClientRect();
        return btnRect.left >= barRect.left - 1 && btnRect.right <= barRect.right + 1;
      }, testId);

      await page.getByTestId("dev-tab-storage").click();
      await expect.poll(() => tabInBarViewport("dev-tab-storage")).toBe(true);
      await page.getByTestId("dev-tab-adlc").click();
      await expect.poll(() => tabInBarViewport("dev-tab-adlc")).toBe(true);
      await page.getByTestId("dev-tab-overrides").focus();
      await expect.poll(() => tabInBarViewport("dev-tab-overrides")).toBe(true);
      await expectNoHorizontalOverflow(page);
    });

    test("reduced motion disables custom filter field animations immediately on open (FE-26)", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await mockHealth(page);
      await gotoWorkbench(page, theme);

      for (const kind of ["interest", "exclude"] as const) {
        await page.getByTestId(`${kind}-filter-btn`).click();
        await page.getByTestId(`${kind}-other-checkbox`).click();
        const animCount = await page.evaluate(() => document.getAnimations().length);
        expect(animCount, `animations after opening ${kind} custom input`).toBe(0);
        await expect(page.getByTestId(`${kind}-other-input`)).toBeVisible();
        await page.getByTestId(`${kind}-popover-close`).click();
      }
    });

    test("skipped and cancelled pipeline steps meet 4.5:1 composited contrast (FE-27)", async ({ page }) => {
      await mockHealth(page);
      const skippedSse = sseForResult(makeResult())
        .split("\n\n")
        .filter((frame) => !frame.includes('"node":"editor"'))
        .join("\n\n");
      await mockResult(page, skippedSse);
      await gotoWorkbench(page, theme);
      await page.getByTestId("synthesize-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      const toggle = page.getByTestId("stepper-toggle-btn");
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();

      const skipped = page.getByTestId("step-editor");
      await expect(skipped).toHaveAttribute("data-status", "skipped");
      await expect(page.getByTestId("brief-view")).toHaveCSS("opacity", "1");
      await expectContrast(skipped.locator(".sse-node-label"));
      await expectContrast(skipped.locator(".sse-node-ms"));
      await skipped.scrollIntoViewIfNeeded();
      await capture(page, "skipped-step");

      // Also check a cancelled step (verifier running -> done cancelled)
      await mockResult(page, runningSse() + encodeFrames([["done", { status: "cancelled", duration_ms: 30 }]]));
      await page.getByTestId("synthesize-btn").click();
      await expect(page.getByTestId("cancelled-banner")).toBeVisible();
      const cancelled = page.getByTestId("step-verifier");
      await expect(cancelled).toHaveAttribute("data-status", "cancelled");
      await expectContrast(cancelled.locator(".sse-node-label"));
      await expectContrast(cancelled.locator(".sse-node-ms"));
    });

    test("closed mobile rail is inert, open drawer manages focus, and dismissal restores focus to menu button (FE-28)", async ({ page }) => {
      test.skip(page.viewportSize()!.width !== 390, "Mobile drawer focus management");
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);

      const rail = page.getByTestId("left-rail");
      const menuBtn = page.getByTestId("mobile-menu-btn");
      await expect(rail).toHaveAttribute("inert", "");

      // Tabbing from page load must never focus inside the closed mobile rail or at negative x
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press("Tab");
        const activeInfo = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el) return { inRail: false, x: 0 };
          return {
            inRail: Boolean(el.closest(".left-rail")),
            x: el.getBoundingClientRect().x,
          };
        });
        expect(activeInfo.inRail).toBe(false);
        expect(activeInfo.x).toBeGreaterThanOrEqual(0);
      }

      // Opening drawer removes inert, moves focus inside drawer, and traps Tab
      await menuBtn.click();
      await expect(rail).not.toHaveAttribute("inert", "");
      await expect.poll(() => rail.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Shift+Tab");
      expect(await rail.evaluate((el) => el.contains(document.activeElement))).toBe(true);

      // Escape closes drawer, restores inert, and returns focus to visible menu button
      await page.keyboard.press("Escape");
      await expect(rail).toHaveAttribute("inert", "");
      await expect(menuBtn).toBeFocused();

      await openByok(page);
      await expect(page.getByTestId("byok-modal")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("byok-modal")).toHaveCount(0);
      await expect(page.getByTestId("dev-byok-btn")).toBeFocused();
    });

    test("cold 390px load with reduced motion measures chip row accurately before any edit (FE-29)", async ({ page }) => {
      test.skip(page.viewportSize()!.width !== 390, "Cold 390px chip layout");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/*.woff2", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        await route.continue();
      });
      await mockHealth(page);
      await gotoWorkbench(page, theme);
      await page.evaluate(() => document.fonts.ready);

      const chips = page.getByTestId("filter-chips-box");
      const toggle = page.getByTestId("toggle-filter-chips-btn");
      await expect.poll(async () => {
        const snapshot = await chips.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          const all = [...element.querySelectorAll<HTMLElement>(".topic-chip")];
          const items = all.map((chip) => {
            const rect = chip.getBoundingClientRect();
            const btn = chip.querySelector<HTMLButtonElement>("button");
            btn?.focus();
            const focused = document.activeElement === btn;
            if (focused) btn?.blur();
            return {
              inBounds: rect.bottom <= bounds.bottom + 0.5 && rect.right <= bounds.right + 0.5,
              inert: chip.hasAttribute("inert"),
              focused,
            };
          });
          return { total: items.length, items };
        });
        const visible = snapshot.items.filter((i) => i.inBounds);
        const clipped = snapshot.items.filter((i) => !i.inBounds);
        return {
          total: snapshot.total,
          visibleCount: visible.length,
          clippedCount: clipped.length,
          allVisibleNotInert: visible.every((i) => !i.inert),
          allClippedInertAndUnfocusable: clipped.every((i) => i.inert && !i.focused),
        };
      }).toMatchObject({
        total: 7,
        allVisibleNotInert: true,
        allClippedInertAndUnfocusable: true,
      });

      const counts = await chips.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const all = [...element.querySelectorAll<HTMLElement>(".topic-chip")];
        const visible = all.filter((chip) => {
          const rect = chip.getBoundingClientRect();
          return rect.bottom <= bounds.bottom + 0.5 && rect.right <= bounds.right + 0.5;
        }).length;
        return { total: all.length, visible, hidden: all.length - visible };
      });
      expect(counts.visible).toBeGreaterThan(0);
      expect(counts.hidden).toBeGreaterThan(0);
      expect(counts.visible + counts.hidden).toBe(counts.total);
      await expect(toggle).toHaveText(`+${counts.hidden}`);
    });

    test("secondary transitions use compositor properties within 360-480ms calm curve (FE-34)", async ({ page }) => {
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      await railClick(page, "dev-studio-btn");

      const report = await page.evaluate(() => {
        const layoutProps = new Set([
          "width", "height", "margin", "margin-left", "margin-right", "margin-top", "margin-bottom",
          "padding", "padding-left", "padding-right", "padding-top", "padding-bottom", "top", "left", "right", "bottom",
        ]);
        const inspect = (selector: string) => {
          const el = document.querySelector<HTMLElement>(selector);
          if (!el) return null;
          const style = getComputedStyle(el);
          const props = style.transitionProperty.split(",").map((s) => s.trim()).filter((p) => p && p !== "all" && p !== "none");
          const durations = style.transitionDuration.split(",").map((s) => Number.parseFloat(s) * 1000);
          const easings = style.transitionTimingFunction;
          return {
            selector,
            props,
            layoutViolations: props.filter((p) => layoutProps.has(p)),
            durations: props.length > 0 ? durations : [],
            easings,
          };
        };
        return {
          mainColumn: inspect(".main-column"),
          subtabIndicator: inspect(".subtab-indicator"),
          ssePanel: inspect(".sse-panel"),
          scenicSkyDay: inspect(".sky-day"),
          scenicSkyNight: inspect(".sky-night"),
          scenicClouds: inspect(".scenic-clouds"),
          scenicStars: inspect(".scenic-stars"),
        };
      });

      for (const entry of Object.values(report)) {
        expect(entry).not.toBeNull();
        expect(entry!.layoutViolations, `${entry!.selector} animates layout`).toEqual([]);
        for (const dur of entry!.durations) {
          expect(dur, `${entry!.selector} duration ${dur}ms`).toBeGreaterThanOrEqual(360);
          expect(dur, `${entry!.selector} duration ${dur}ms`).toBeLessThanOrEqual(480);
        }
        if (entry!.durations.length > 0) {
          expect(entry!.easings).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
        }
      }

      // Check filter popover back on User UI
      await page.getByTestId("dev-exit-btn").click();
      const popoverReport = await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>(".filter-popover")!;
        const style = getComputedStyle(el);
        return {
          props: style.transitionProperty.split(",").map((s) => s.trim()),
          durations: style.transitionDuration.split(",").map((s) => Number.parseFloat(s) * 1000),
          easings: style.transitionTimingFunction,
        };
      });
      expect(popoverReport.props).toEqual(expect.arrayContaining(["opacity", "transform"]));
      for (const dur of popoverReport.durations) {
        expect(dur).toBeGreaterThanOrEqual(360);
        expect(dur).toBeLessThanOrEqual(480);
      }
      expect(popoverReport.easings).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
    });

    test("collapsed desktop rail exposes AI status and expands for theme and Studio actions (FE-35)", async ({ page }) => {
      test.skip(page.viewportSize()!.width < 900, "Desktop collapsed rail");
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      const rail = page.getByTestId("left-rail");

      const aiStatus = page.getByRole("status", { name: "AI Máy chủ (Mặc định)" });
      await expect(aiStatus.locator(".util-title")).toBeVisible();
      await page.getByTestId("rail-collapse-btn").click();
      await expect(rail).toHaveCSS("width", "72px");
      await capture(page, "rail-collapsed-utility");
      await expect(aiStatus).toHaveAttribute("title", "AI Máy chủ (Mặc định)");
      await expect(aiStatus.locator("svg")).toBeVisible();
      await expect(aiStatus.locator(".rail-label-wrap")).toHaveCSS("opacity", "0");

      const nextTheme = theme === "light" ? "dark" : "light";
      await page.getByTestId("theme-switch-btn").click();
      await expect(rail).toHaveCSS("width", "256px");
      await expect(page.locator("html")).toHaveAttribute("data-theme", nextTheme);

      await page.getByTestId("rail-collapse-btn").click();
      await expect(rail).toHaveCSS("width", "72px");
      await page.getByTestId("dev-studio-btn").click();
      await expect(rail).toHaveCSS("width", "256px");
      await expect(page.getByTestId("dev-studio-workspace")).toBeVisible();
    });

    test("recomputes chip overflow when available width grows in normal and reduced motion (FE-43)", async ({ page }) => {
      await mockHealth(page);
      const isMobile = page.viewportSize()!.width === 390;

      for (const motionMode of ["no-preference", "reduce"] as const) {
        await page.emulateMedia({ reducedMotion: motionMode });
        if (isMobile) {
          await page.setViewportSize({ width: 390, height: 844 });
        }
        await gotoWorkbench(page, theme);
        await page.evaluate(() => document.fonts.ready);

        const chips = page.getByTestId("filter-chips-box");
        const toggle = page.getByTestId("toggle-filter-chips-btn");

        if (!isMobile) {
          // 1440px expanded rail: 7 default chips overflow onto 2 rows (+1)
          await expect(toggle).toHaveText("+1");
          await expect(chips.locator(".topic-chip[inert]")).toHaveCount(1);

          // Collapsing rail widens available space so all 7 chips fit on layout row 1
          await page.getByTestId("rail-collapse-btn").click();
          await expect(page.getByTestId("left-rail")).toHaveCSS("width", "72px");
          await expect(toggle).toHaveCount(0);
          await expect(chips.locator(".topic-chip[inert]")).toHaveCount(0);
          await expect.poll(() => chips.evaluate((box) => {
            const bounds = box.getBoundingClientRect();
            const list = [...box.querySelectorAll<HTMLElement>(".topic-chip")];
            return list.length === 7 && list.every((chip) => {
              const rect = chip.getBoundingClientRect();
              const style = getComputedStyle(chip);
              return Number(style.opacity) === 1
                && rect.bottom <= bounds.bottom + 0.5
                && rect.right <= bounds.right + 0.5;
            });
          })).toBe(true);

          // Expanding rail back shrinks available width and restores +1 overflow accurately
          await page.getByTestId("rail-brand-trigger").click();
          await expect(page.getByTestId("left-rail")).toHaveCSS("width", "256px");
          await expect(toggle).toHaveText("+1");
          await expect(chips.locator(".topic-chip[inert]")).toHaveCount(1);
        } else {
          // 390px: remove one visible chip leaving 6, then widen to 1440px where all 6 fit on one row
          await expect(toggle).toBeVisible();
          await chips.locator(".topic-chip:not([inert]) .topic-chip-remove").first().click();
          await expect(chips.locator(".topic-chip")).toHaveCount(6);
          await expect(toggle).toBeVisible();

          await page.setViewportSize({ width: 1440, height: 900 });
          await expect(toggle).toHaveCount(0);
          await expect(chips.locator(".topic-chip[inert]")).toHaveCount(0);
          await expect.poll(() => chips.evaluate((box) => {
            const bounds = box.getBoundingClientRect();
            const list = [...box.querySelectorAll<HTMLElement>(".topic-chip")];
            return list.length === 6 && list.every((chip) => {
              const rect = chip.getBoundingClientRect();
              const style = getComputedStyle(chip);
              return Number(style.opacity) === 1
                && rect.bottom <= bounds.bottom + 0.5
                && rect.right <= bounds.right + 0.5;
            });
          })).toBe(true);
        }
      }

      if (isMobile) {
        await page.setViewportSize({ width: 390, height: 844 });
      }
    });

    test("bounds 100-char BYOK model identifiers inside ADLC cards and buttons at 390px (FE-45)", async ({ page }) => {
      test.skip(page.viewportSize()!.width !== 390, "Mobile 390px ADLC bounds check");
      await mockHealth(page, true);
      await mockResult(page);
      await gotoWorkbench(page, theme);

      const longModelId = "a".repeat(100);
      await openByok(page);
      await page.getByTestId("byok-model-input").fill(longModelId);
      await page.getByTestId("byok-api-key-input").fill("fixture-key-for-adlc-layout");
      await page.getByTestId("byok-save-btn").click();

      await page.getByTestId("dev-quick-run-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await page.getByTestId("dev-tab-adlc").click();

      const panel = page.getByTestId("dev-adlc-panel");
      await expect(panel).toContainText(longModelId);

      const geometry = await panel.evaluate((root) => {
        const docWidth = document.documentElement.scrollWidth;
        const cards = [...root.querySelectorAll<HTMLElement>(".dev-panel")];
        const cardReports = cards.map((card) => {
          const cardRect = card.getBoundingClientRect();
          const overflowing = [...card.querySelectorAll<HTMLElement>("*")].filter((child) => {
            if (child.closest("svg")) return false;
            const rect = child.getBoundingClientRect();
            return rect.width > 0 && (rect.right > cardRect.right + 0.5 || rect.left < cardRect.left - 0.5);
          }).map((el) => ({
            tag: el.tagName,
            cls: el.className,
            right: el.getBoundingClientRect().right,
            cardRight: cardRect.right,
          }));
          return {
            clientWidth: card.clientWidth,
            scrollWidth: card.scrollWidth,
            overflowing,
          };
        });
        const versionButtons = [...root.querySelectorAll<HTMLButtonElement>(".version-pills button")].map((btn) => {
          const cardRect = btn.closest<HTMLElement>(".dev-panel")!.getBoundingClientRect();
          const btnRect = btn.getBoundingClientRect();
          return {
            text: btn.textContent?.trim() ?? "",
            insideCard: btnRect.left >= cardRect.left - 0.5 && btnRect.right <= cardRect.right + 0.5,
            width: btnRect.width,
            height: btnRect.height,
          };
        });
        return { docWidth, cardReports, versionButtons };
      });

      expect(geometry.docWidth).toBe(390);
      expect(geometry.versionButtons).toHaveLength(1);
      expect(geometry.versionButtons[0].text).toContain(longModelId);
      expect(geometry.versionButtons[0].insideCard).toBe(true);
      expect(geometry.versionButtons[0].height).toBeGreaterThanOrEqual(43.99);
      for (const card of geometry.cardReports) {
        expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
        expect(card.overflowing).toEqual([]);
      }
      await capture(page, "dev-adlc-long-model");
    });

    test("uses opacity/scale citation ring at 360-480ms calm curve and avoids box-shadow animations (FE-46)", async ({ page }) => {
      await mockHealth(page);
      const result = makeResult();
      await mockResult(page, sseForResult(result));
      await gotoWorkbench(page, theme);

      // 1. Theme change must not animate box-shadow on .glass-surface or background on scenic sun
      const surfaceProps = await page.evaluate(() => {
        const surface = document.querySelector<HTMLElement>(".glass-surface")!;
        return getComputedStyle(surface).transitionProperty.split(",").map((s) => s.trim());
      });
      expect(surfaceProps).not.toContain("box-shadow");

      await railClick(page, "theme-switch-btn");
      const themeAnims = await page.evaluate(() => {
        const metaKeys = new Set(["offset", "computedOffset", "easing", "composite"]);
        return document.getAnimations().map((anim) => {
          const effect = anim.effect as KeyframeEffect | null;
          const keyframes = effect?.getKeyframes?.() ?? [];
          const props = [...new Set(keyframes.flatMap((kf) =>
            Object.keys(kf).filter((key) => !metaKeys.has(key)),
          ))];
          return {
            transitionProperty: "transitionProperty" in anim ? (anim as CSSTransition).transitionProperty : null,
            animationName: "animationName" in anim ? (anim as CSSAnimation).animationName : null,
            props,
          };
        });
      });
      expect(themeAnims.filter((a) => a.transitionProperty === "box-shadow" || a.props.includes("boxShadow"))).toEqual([]);
      expect(themeAnims.filter((a) => a.animationName === "sunArcSet" && a.props.some((p) => p.startsWith("background")))).toEqual([]);

      // Close mobile drawer if open before running brief
      if (page.viewportSize()!.width === 390) {
        await page.getByTestId("mobile-backdrop").click({ position: { x: 365, y: 25 } });
      }

      // 2. Citation click produces an opacity/scale ring animation at 360-480ms on cubic-bezier(0.22, 1, 0.36, 1) with no box-shadow
      await page.getByTestId("synthesize-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      const targetEvidence = result.items[0].claims[0].evidence[0];
      await citation(page, result.items[0].claims[0].id, targetEvidence).click();

      const citeAnims = await page.evaluate(() => {
        const metaKeys = new Set(["offset", "computedOffset", "easing", "composite"]);
        return document.getAnimations()
          .filter((anim) => {
            const effect = anim.effect as KeyframeEffect | null;
            const target = effect?.target;
            return target instanceof Element && target.matches(".sentence-row.cite-pulse");
          })
          .map((anim) => {
            const effect = anim.effect as KeyframeEffect;
            const timing = effect.getComputedTiming();
            const keyframes = effect.getKeyframes();
            const props = [...new Set(keyframes.flatMap((kf) =>
              Object.keys(kf).filter((key) => !metaKeys.has(key)),
            ))];
            const easings = [...new Set(keyframes.map((kf) => kf.easing).filter(Boolean))];
            const transforms = keyframes.map((kf) => String(kf.transform ?? "")).filter(Boolean);
            return {
              pseudoElement: effect.pseudoElement,
              duration: Number(timing.duration),
              props,
              easings,
              transforms,
            };
          });
      });

      const ringAnim = citeAnims.find((a) => a.props.includes("opacity") || a.props.includes("transform") || a.props.includes("boxShadow"));
      expect(ringAnim, "citation ring animation must run").toBeTruthy();
      expect(ringAnim!.pseudoElement).toBe("::after");
      expect(ringAnim!.props).not.toContain("boxShadow");
      expect(ringAnim!.props.sort()).toEqual(["opacity", "transform"]);
      expect(ringAnim!.transforms.some((t) => t.includes("scale(") || t.includes("matrix("))).toBe(true);
      expect(ringAnim!.duration).toBeGreaterThanOrEqual(360);
      expect(ringAnim!.duration).toBeLessThanOrEqual(480);
      expect(ringAnim!.easings).toContain("cubic-bezier(0.22, 1, 0.36, 1)");

      await page.emulateMedia({ reducedMotion: "reduce" });
      if (page.viewportSize()!.width === 390) {
        await page.getByTestId("mobile-pane-digest").click();
      }
      await citation(page, result.items[0].claims[0].id, targetEvidence).click();
      const reducedCiteAnims = await page.evaluate(() =>
        document.getAnimations().filter((anim) => {
          const target = (anim.effect as KeyframeEffect | null)?.target;
          return target instanceof Element && target.matches(".sentence-row");
        }).length,
      );
      expect(reducedCiteAnims).toBe(0);
    });
  });
}
