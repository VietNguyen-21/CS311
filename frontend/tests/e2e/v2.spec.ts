import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";
import type { BriefRequest } from "../../src/api/types.ts";
import { configuredStudioLlm, encodeFrames, makeResult, pasteText, runningSse, sseForResult } from "../fixtures.ts";
import {
  capture, citation, expectContrast, expectMobileTargets, expectNoHorizontalOverflow, gotoWorkbench,
  mockHealth, mockResult, openByok, openMobileRail, railClick, usePageChecks, verifyFirstDiscoverCard,
} from "./workbench.ts";

usePageChecks(test);

async function expectTimingToken(locator: Locator, token: string) {
  const { durations, tokenDuration } = await locator.evaluate((element, property) => {
    const css = getComputedStyle(element);
    const seconds = (value: string) => Number.parseFloat(value) / (value.trim().endsWith("ms") ? 1000 : 1);
    return {
      durations: css.transitionDuration.split(",").map(seconds),
      tokenDuration: seconds(css.getPropertyValue(property)),
    };
  }, token);
  expect(tokenDuration).toBeGreaterThan(0);
  for (const duration of durations) expect(duration).toBeCloseTo(tokenDuration);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    test("cold reduced-motion chip layout follows the drawer width without an edit (FE-29 and FE-43)", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await mockHealth(page);
      await gotoWorkbench(page, theme);
      await page.getByTestId("personalize-btn").click();

      const chips = page.getByTestId("filter-chips-box");
      const toggle = page.getByTestId("toggle-filter-chips-btn");
      const row = () => chips.evaluate((element) => {
        const tags = [...element.querySelectorAll<HTMLElement>(".topic-chip")];
        const firstRow = tags.filter((tag) => tag.offsetTop === tags[0]?.offsetTop);
        return {
          hidden: tags.length - firstRow.length,
          inert: tags.filter((tag) => tag.inert).length,
          height: element.clientHeight,
          firstRowHeight: Math.max(0, ...firstRow.map((tag) => tag.offsetHeight)),
        };
      });
      await expect.poll(async () => {
        const current = await row();
        return current.hidden > 0 && current.inert === current.hidden && current.height === current.firstRowHeight;
      }).toBe(true);
      const narrow = await row();
      await expect(toggle).toHaveText(`+${narrow.hidden}`);
      expect(await chips.evaluate((node) => node.getAnimations({ subtree: true }).length)).toBe(0);

      await page.setViewportSize({ width: 620, height: 844 });
      await expect.poll(async () => (await row()).hidden).toBeLessThan(narrow.hidden);
      const wide = await row();
      expect(wide.inert).toBe(wide.hidden);
      expect(wide.height).toBe(wide.firstRowHeight);
    });

    test("filter chips inside PersonalizationDrawer show one row, count overflow, and expand in place", async ({ page }) => {
      await mockHealth(page);
      await gotoWorkbench(page, theme);
      await page.getByTestId("personalize-btn").click();
      await expect(page.getByTestId("personalize-drawer")).toBeVisible();

      const draft = page.getByTestId("personalize-interest-input");
      for (const label of ["đánh giá", "truy xuất", "nguồn gốc"]) {
        await draft.fill((label + " trích dẫn kiểm chứng ").repeat(4).trim().slice(0, 100));
        await page.getByTestId("personalize-interest-add-btn").click();
      }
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

    test("applies personalization filters, verifies article_ids, renders untrusted context safely, and keeps history in RAM", async ({ page }) => {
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

      await page.getByTestId("personalize-btn").click();
      await page.getByTestId("personalize-interest-FastAPI").click();
      await page.getByTestId("personalize-interest-input").fill("Evidence retrieval");
      await page.getByTestId("personalize-interest-add-btn").click();
      await page.getByTestId("personalize-exclude-marketing").click();
      await page.getByTestId("personalize-exclude-input").fill("Sponsored benchmarks");
      await page.getByTestId("personalize-exclude-add-btn").click();
      await page.getByTestId("personalize-apply-btn").click();

      await railClick(page, "rail-nav-sources");
      await checkUserInputs();
      await page.getByTestId("custom-source-url-input").fill("https://example.test/news/feed.xml");
      await page.getByTestId("add-source-submit-btn").click();
      await expect(page.getByTestId("sources-grid")).toContainText("example.test");

      await railClick(page, "rail-nav-discover");
      const [request] = await Promise.all([
        page.waitForRequest("**/api/briefs/stream"),
        verifyFirstDiscoverCard(page),
      ]);
      const payload = request.postDataJSON() as BriefRequest;
      expect(payload.profile.interests).toEqual(expect.arrayContaining(["FastAPI", "Evidence retrieval"]));
      expect(payload.profile.excluded_topics).toEqual(expect.arrayContaining(["marketing", "Sponsored benchmarks"]));
      expect(payload.article_ids).toEqual(["a_disc_1"]);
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
      await verifyFirstDiscoverCard(page);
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

    test("editorial surfaces use zero backdrop-filter blur and pass WCAG 4.5:1 contrast", async ({ page }) => {
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      await expect(page.getByTestId("discover-view")).toHaveCSS("opacity", "1");

      await expectContrast(page.getByTestId("topbar-title"));
      await expectContrast(page.getByTestId("personalize-btn"));
      await expectContrast(page.getByTestId("topic-pill-for_you"));

      const blurViolations = () => page.evaluate(() =>
        [...document.querySelectorAll("*")].filter((node) => {
          const style = getComputedStyle(node);
          return style.backdropFilter !== "none" || node.matches(".ambient-orb");
        }).map((node) => node.getAttribute("class") ?? node.tagName),
      );
      expect(await blurViolations()).toEqual([]);

      await page.getByTestId("personalize-btn").click();
      expect(await blurViolations()).toEqual([]);
      await page.getByTestId("personalize-close-btn").click();

      await openByok(page);
      expect(await blurViolations()).toEqual([]);
    });

    test("desktop rail collapses 240px to 64px without shifting icons and digest indicator slides cleanly", async ({ page }) => {
      test.skip(page.viewportSize()!.width < 900, "The mobile rail uses a drawer");
      await mockHealth(page);
      await mockResult(page);
      await gotoWorkbench(page, theme);
      const rail = page.getByTestId("left-rail");
      await expect(rail).toHaveCSS("width", "240px");
      await capture(page, "rail-expanded");
      for (const [clickId, width] of [["rail-collapse-btn", 64], ["rail-brand-trigger", 240]] as const) {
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
        expect(samples.some((sample) => sample.width > 65 && sample.width < 239)).toBe(true);
        expect(samples.every((sample) => sample.x.every((x, i) => x === samples[0].x[i]))).toBe(true);
        if (width === 64) {
          await expect(page.getByTestId("rail-collapse-btn")).toBeHidden();
          await capture(page, "rail-collapsed");
        }
      }

      await verifyFirstDiscoverCard(page);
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

    test("all mobile controls meet 44 by 44 pixels across Discover, Search, Drawer, Detail, Sources, and Dev Studio (FE-20)", async ({ page }) => {
      test.skip(page.viewportSize()!.width !== 390, "Mobile hit targets");
      await mockHealth(page, true, configuredStudioLlm);
      await mockResult(page);
      await page.route("**/api/dev/annotations**", (route) => route.fulfill({ json: [] }));
      await gotoWorkbench(page, theme);
      await expectMobileTargets(page.locator(".topbar"));
      await expectMobileTargets(page.getByTestId("topic-pills-row"));
      await expectMobileTargets(page.getByTestId("discover-grid"));

      await openMobileRail(page);
      await expectMobileTargets(page.getByTestId("left-rail"));
      await capture(page, "rail-open");
      await page.getByTestId("mobile-backdrop").click({ position: { x: 365, y: 25 } });
      await capture(page, "rail-closed");

      await page.getByTestId("mobile-search-btn").click();
      await expectMobileTargets(page.getByTestId("search-panel"));
      await page.getByTestId("search-panel-close").click();

      await page.getByTestId("personalize-btn").click();
      await expectMobileTargets(page.getByTestId("personalize-drawer"));
      await page.getByTestId("personalize-close-btn").click();

      await openByok(page);
      const byokModal = page.getByTestId("byok-modal");
      await expect(byokModal.locator(".modal-card")).toHaveCSS("opacity", "1");
      await expectMobileTargets(byokModal);
      await page.getByTestId("byok-close-btn").click();
      await page.getByTestId("dev-exit-btn").click();

      await railClick(page, "rail-nav-sources");
      await expectMobileTargets(page.getByTestId("sources-view"));

      await railClick(page, "rail-nav-discover");
      await verifyFirstDiscoverCard(page);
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

    test("reduced motion disables animations immediately when opening PersonalizationDrawer and SearchPanel (FE-26)", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await mockHealth(page);
      await gotoWorkbench(page, theme);

      await page.getByTestId("personalize-btn").click();
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      await expect(page.getByTestId("personalize-drawer")).toBeVisible();
      await page.getByTestId("personalize-close-btn").click();
      const mobileSearch = page.getByTestId("mobile-search-btn");
      await (await mobileSearch.isVisible() ? mobileSearch : page.getByTestId("rail-search-trigger")).click();
      const search = page.getByTestId("search-panel");
      await expect(search).toBeVisible();
      await expect(search).toHaveCSS("transition-property", "none");
      expect(await search.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);

      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect(search).toHaveCSS("transition-property", "transform");
      await expectTimingToken(search, "--dur-slow");
      await page.getByTestId("search-panel-close").click();
      await page.getByTestId("personalize-btn").click();
      const chip = page.getByTestId("filter-chips-box").locator(".topic-chip").first();
      await expect(chip).toHaveCSS("transition-property", "opacity, transform");
      await expectTimingToken(chip, "--dur-calm");
    });

    test("skipped and cancelled pipeline steps meet 4.5:1 composited contrast (FE-27)", async ({ page }) => {
      await mockHealth(page);
      const skippedSse = sseForResult(makeResult())
        .split("\n\n")
        .filter((frame) => !frame.includes('"node":"editor"'))
        .join("\n\n");
      await mockResult(page, skippedSse);
      await gotoWorkbench(page, theme);
      await verifyFirstDiscoverCard(page);
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      const toggle = page.getByTestId("stepper-toggle-btn");
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();

      const skipped = page.getByTestId("step-editor");
      await expect(skipped).toHaveAttribute("data-status", "skipped");
      await expect(page.getByTestId("article-detail-view")).toHaveCSS("opacity", "1");
      await expectContrast(skipped.locator(".sse-node-label"));
      await expectContrast(skipped.locator(".sse-node-ms"));
      await skipped.scrollIntoViewIfNeeded();
      await capture(page, "skipped-step");

      await mockResult(page, runningSse() + encodeFrames([["done", { status: "cancelled", duration_ms: 30 }]]));
      await page.getByTestId("detail-back-btn").click();
      await verifyFirstDiscoverCard(page);
      await expect(page.getByTestId("cancelled-banner")).toBeVisible();
      await expect(page.getByTestId("article-detail-view")).toHaveCSS("opacity", "1");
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

      await menuBtn.click();
      await expect(rail).not.toHaveAttribute("inert", "");
      await expect.poll(() => rail.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Shift+Tab");
      expect(await rail.evaluate((el) => el.contains(document.activeElement))).toBe(true);

      await page.keyboard.press("Escape");
      await expect(rail).toHaveAttribute("inert", "");
      await expect(menuBtn).toBeFocused();

      await openByok(page);
      await expect(page.getByTestId("byok-modal")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("byok-modal")).toHaveCount(0);
      await expect(page.getByTestId("dev-byok-btn")).toBeFocused();
    });

    test("collapsed desktop rail exposes AI status and expands for theme and Studio actions (FE-35)", async ({ page }) => {
      test.skip(page.viewportSize()!.width < 900, "Desktop collapsed rail");
      await mockHealth(page, true);
      await gotoWorkbench(page, theme);
      const rail = page.getByTestId("left-rail");

      const aiStatus = page.getByRole("status", { name: "AI Máy chủ (Mặc định)" });
      await expect(aiStatus.locator(".util-title")).toBeVisible();
      await page.getByTestId("rail-collapse-btn").click();
      await expect(rail).toHaveCSS("width", "64px");
      await capture(page, "rail-collapsed-utility");
      await expect(aiStatus).toHaveAttribute("title", "AI Máy chủ (Mặc định)");
      await expect(aiStatus.locator("svg")).toBeVisible();
      await expect(aiStatus.locator(".rail-label-wrap")).toHaveCSS("opacity", "0");

      const nextTheme = theme === "light" ? "dark" : "light";
      await page.getByTestId("theme-collapsed-btn").click();
      await expect(rail).toHaveCSS("width", "240px");
      await page.getByTestId(`theme-btn-${nextTheme}`).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", nextTheme);

      await page.getByTestId("rail-collapse-btn").click();
      await expect(rail).toHaveCSS("width", "64px");
      await page.getByTestId("dev-studio-btn").click();
      await expect(rail).toHaveCSS("width", "240px");
      await expect(page.getByTestId("dev-studio-workspace")).toBeVisible();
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

      await verifyFirstDiscoverCard(page);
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
