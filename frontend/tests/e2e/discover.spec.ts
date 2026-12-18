import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { BriefRequest, DiscoverTopic, RetrieveRequest } from "../../src/api/types.ts";
import { DISCOVER_DEFAULT_INTERESTS } from "../../src/lib/discover.ts";
import {
  makeDiscoverResponse,
  makeRetrieveResponse,
  makeSelectedArticlesResult,
  sampleCorpusStats,
  sseForResult,
} from "../fixtures.ts";
import {
  citation,
  expandStepper,
  expectActiveSentence,
  expectContrast,
  expectMobileTargets,
  expectNoHorizontalOverflow,
  gotoWorkbench,
  mockHealth,
  openMobileRail,
  railClick,
  usePageChecks,
} from "./workbench.ts";

usePageChecks(test, [400, 422, 502, 503]);

async function openSearch(page: Page) {
  const mobile = page.getByTestId("mobile-search-btn");
  const opener = await mobile.isVisible() ? mobile : page.getByTestId("rail-search-trigger");
  await opener.click();
  return opener;
}

test("Search keeps its shortcut and has one query clear button", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");
  const rail = page.getByTestId("left-rail");
  await expect(rail).not.toContainText("Ctrl K");
  await expect(rail.getByTestId("rail-search-trigger")).toContainText("Tìm kiếm & Truy xuất (Ctrl+K)");

  await page.keyboard.press("Control+k");
  const panel = page.getByTestId("search-panel");
  const query = panel.getByRole("searchbox", { name: "Nhập truy vấn tìm kiếm bài viết" });
  await expect(query).toBeFocused();
  await expect(query).toHaveAttribute("type", "text");
  await query.fill("RAG");

  const clear = panel.getByRole("button", { name: "Xóa truy vấn tìm kiếm" });
  await expect(clear).toHaveCount(1);
  await clear.click();
  await expect(query).toHaveValue("");
  await expect(query).toBeFocused();
  await expect(clear).toHaveCount(0);
});

test("filter changes clear the basket and abort a stale search without clearing its query", async ({ page }) => {
  await mockHealth(page);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  let searches = 0;
  await page.route("**/api/retrieve", async (route) => {
    if (++searches === 2) await delayed;
    await route.fulfill({ json: makeRetrieveResponse("RAG") }).catch(() => {});
  });
  await page.goto("/");
  await openSearch(page);
  const query = page.getByTestId("search-query-input");
  await query.fill("RAG");
  await page.getByTestId("search-submit-btn").click();
  await page.getByTestId("search-select-a_disc_1").check();
  await page.getByTestId("search-panel-close").click();
  await expect(page.getByTestId("discover-basket-bar")).toBeVisible();
  await openSearch(page);
  const failed = page.waitForEvent("requestfailed", { predicate: (request) => request.url().endsWith("/api/retrieve") });
  const sent = page.waitForRequest("**/api/retrieve");
  try {
    await page.getByTestId("search-submit-btn").click();
    await sent;
    await page.getByTestId("search-panel-close").click();
    await page.getByTestId("personalize-btn").click();
    await page.getByTestId("personalize-exclude-input").fill("marketing");
    await page.getByTestId("personalize-exclude-add-btn").click();
    await page.getByTestId("personalize-apply-btn").click();
    expect((await failed).failure()).not.toBeNull();
  } finally {
    release();
  }
  await expect(page.getByTestId("discover-basket-bar")).toHaveCount(0);
  await openSearch(page);
  await expect(query).toHaveValue("RAG");
  await expect(page.getByTestId("search-meta")).toHaveCount(0);
  await expect(page.getByTestId("search-submit-btn")).toBeEnabled();

  await page.getByTestId("search-submit-btn").click();
  await page.getByTestId("search-select-a_disc_1").check();
  await page.getByTestId("search-panel-close").click();
  await railClick(page, "rail-nav-profile");
  await page.getByTestId("profile-card-infra-sec").getByRole("button", { name: "Chọn hồ sơ này" }).click();
  await railClick(page, "rail-nav-discover");
  await expect(page.getByTestId("discover-basket-bar")).toHaveCount(0);
  await openSearch(page);
  await expect(query).toHaveValue("RAG");
  await expect(page.getByTestId("search-meta")).toHaveCount(0);
});

for (const width of [390, 960, 1280]) {
  test(`Search uses the overlay focus guard at ${width}px and Escape restores its opener`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await mockHealth(page);
    await page.goto("/");
    const opener = await openSearch(page);
    const panel = page.getByTestId("search-panel");
    const query = page.getByTestId("search-query-input");
    await expect(query).toBeFocused();
    await query.fill("RAG");
    await page.getByTestId("search-submit-btn").click();
    await page.getByTestId("search-select-a_disc_1").check();
    const first = page.getByTestId("search-panel-close");
    const last = page.getByTestId("search-verify-selected-btn");
    if (width < 1024) {
      await expect(panel).toHaveAttribute("aria-modal", "true");
      await expect(page.locator(".main-column")).toHaveAttribute("inert", "");
      await expect(page.getByTestId("left-rail")).toHaveAttribute("inert", "");
      await last.focus();
      await page.keyboard.press("Tab");
      await expect(first).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(last).toBeFocused();
    } else {
      await expect(page.locator(".main-column")).not.toHaveAttribute("inert", "");
      await expect(page.getByTestId("left-rail")).not.toHaveAttribute("inert", "");
      await page.getByTestId("topic-pill-all").click();
      await expect(page.getByTestId("topic-pill-all")).toHaveAttribute("aria-selected", "true");
      await page.setViewportSize({ width: 960, height: 844 });
      await expect(panel).toHaveAttribute("aria-modal", "true");
      await expect(query).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
}

test.describe("Phase 8 Theme System & Pre-Paint Script", () => {
  test("pre-paint script resolves theme before React mounts with zero flash", async ({ page }) => {
    await mockHealth(page);
    await page.emulateMedia({ colorScheme: "dark" });

    let themeBeforeReact: string | null = null;
    await page.route("**/assets/*.js", async (route) => {
      themeBeforeReact = await page.evaluate(() =>
        document.documentElement.getAttribute("data-theme"),
      );
      await route.continue();
    });

    await page.goto("/");
    expect(themeBeforeReact).toBe("dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#141619");
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
  });

  test("follows live OS changes, persists manual override only under veribrief-theme, and resets cleanly", async ({ page }) => {
    await mockHealth(page);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);

    // Live OS switch updates theme while in system mode
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);

    // Manual override writes ONLY veribrief-theme and ignores subsequent OS switches
    await railClick(page, "theme-btn-light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => Object.entries(localStorage))).toEqual([
      ["veribrief-theme", "light"],
    ]);

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // Reload preserves manual light override before paint
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // Reset to "Theo hệ thống" clears veribrief-theme and syncs immediately to OS dark
    await railClick(page, "theme-btn-system");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  });
});

for (const theme of ["light", "dark"] as const) {
  test.describe(`Phase 8 Discover, Search & Personalization (${theme})`, () => {
    test("loads Discover immediately, switches all 7 Topic Pills, checks contrast, and handles 503 without demo fallback", async ({ page }) => {
      const discoverUrls: string[] = [];
      let failDiscover = false;
      await mockHealth(page);
      await page.route("**/api/discover*", (route) => {
        discoverUrls.push(route.request().url());
        if (failDiscover) {
          return route.fulfill({
            status: 503,
            json: { error: { code: "storage_unavailable", message: "DB unavailable." } },
          });
        }
        const topic = (new URL(route.request().url()).searchParams.get("topic") ?? "for_you") as DiscoverTopic;
        return route.fulfill({ json: makeDiscoverResponse(topic) });
      });

      await gotoWorkbench(page, theme);
      await expect(page.getByTestId("discover-card-featured-a_disc_1")).toBeVisible();
      await expect(page.getByTestId("discover-view")).toHaveCSS("opacity", "1");
      expect(discoverUrls).toHaveLength(1);
      const initial = new URL(discoverUrls[0]);
      expect(initial.searchParams.get("topic")).toBe("for_you");
      expect(initial.searchParams.get("days")).toBe("7");
      expect(initial.searchParams.getAll("interest")).toEqual([...DISCOVER_DEFAULT_INTERESTS]);

      // WCAG 4.5:1 contrast checks across Discover editorial elements
      await expectContrast(page.getByTestId("topbar-title"));
      await expectContrast(page.getByTestId("topic-pill-for_you"));
      await expectContrast(page.getByTestId("discover-verify-a_disc_1"));
      await expectContrast(page.getByTestId("discover-verify-a_disc_2"));

      // Verify all 7 Topic Pills send exact contract topic params
      const topics: DiscoverTopic[] = ["all", "ai_llm", "systems", "security", "open_source", "arxiv", "for_you"];
      for (const topic of topics) {
        const nextReq = page.waitForRequest(
          (req) => req.url().includes("/api/discover") && new URL(req.url()).searchParams.get("topic") === topic,
        );
        await page.getByTestId(`topic-pill-${topic}`).click();
        await nextReq;
        if (topic === "all") {
          await expect(page.getByTestId("discover-featured-fallback-meta")).toBeVisible();
        }
      }

      // 503 storage_unavailable shows error banner and ZERO demo cards
      failDiscover = true;
      await page.getByTestId("topic-pill-security").click();
      const errorBox = page.getByTestId("discover-error");
      await expect(errorBox).toBeVisible();
      await expect(errorBox).toContainText("storage_unavailable");
      await expect(page.getByTestId("discover-grid")).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    });

    test("searches via POST /api/retrieve, renders reasons/errors, and verifies multi-select article_ids end-to-end", async ({ page }) => {
      const retrieveRequests: RetrieveRequest[] = [];
      const briefRequests: BriefRequest[] = [];
      let retrieveMode: "ok" | "502" | "400" | "503" = "ok";

      await mockHealth(page);
      await page.route("**/api/retrieve", (route) => {
        const body = route.request().postDataJSON() as RetrieveRequest;
        retrieveRequests.push(body);
        if (retrieveMode === "502") {
          return route.fulfill({
            status: 502,
            json: {
              error: {
                code: "provider_error",
                message: "Upstream rate limit",
                stage: "rerank",
                error_kind: "rate_limit",
              },
            },
          });
        }
        if (retrieveMode === "400") {
          return route.fulfill({
            status: 400,
            json: { error: { code: "option_unavailable", message: "Server AI not configured." } },
          });
        }
        if (retrieveMode === "503") {
          return route.fulfill({
            status: 503,
            json: { error: { code: "storage_unavailable", message: "DB unavailable." } },
          });
        }
        return route.fulfill({ json: makeRetrieveResponse(body.query) });
      });

      await page.route("**/api/briefs/stream", (route) => {
        const request = route.request().postDataJSON() as BriefRequest;
        briefRequests.push(request);
        const result = makeSelectedArticlesResult(request.article_ids ?? []);
        return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
      });

      await gotoWorkbench(page, theme);
      await expect(page.getByTestId("discover-grid")).toBeVisible();

      // Select one card in Discover
      await page.getByTestId("discover-select-a_disc_3").check();
      await expect(page.getByTestId("discover-basket-bar")).toContainText("Đã chọn 1/10");

      // Open Search panel (mobile topbar icon or desktop rail trigger)
      await openSearch(page);
      await expect(page.getByTestId("search-panel")).toBeVisible();

      if (page.viewportSize()!.width === 390) {
        await expectMobileTargets(page.getByTestId("search-panel"));
      }

      // Test 502 / 400 / 503 error states without silent fallback
      await page.getByTestId("search-query-input").fill("đánh giá RAG");
      for (const [mode, expected] of [
        ["502", /giới hạn tốc độ \(429\)/],
        ["400", /Nhà cung cấp AI mặc định của máy chủ chưa được cấu hình/],
        ["503", /Kho dữ liệu bài viết hiện không khả dụng/],
      ] as const) {
        retrieveMode = mode;
        await page.getByTestId("search-submit-btn").click();
        const err = page.getByTestId("search-error");
        await expect(err).toContainText(expected);
        await expect(page.getByTestId("search-hit-a_disc_1")).toHaveCount(0);
      }

      // Successful reranked search
      retrieveMode = "ok";
      await page.getByTestId("search-submit-btn").click();
      const meta = page.getByTestId("search-meta");
      await expect(meta).toHaveAttribute("data-reranked", "true");
      await expect(meta).toHaveAttribute("data-run-mode", "byok");
      await expect(page.getByTestId("search-reason-a_disc_1")).toContainText("Lý do khớp");
      expect(retrieveRequests.at(-1)?.profile?.interests.length).toBeGreaterThanOrEqual(1);

      // Select search hit -> shared basket has 2 -> Verify & summarize
      await page.getByTestId("search-select-a_disc_1").check();
      await expect(page.getByTestId("search-selection-tray")).toContainText("Đã chọn 2/10");
      await page.getByTestId("search-verify-selected-btn").click();

      await expect(page.getByTestId("search-panel")).toHaveCount(0);
      await expect(page.getByTestId("article-detail-view")).toBeVisible();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await expandStepper(page);
      await expect(page.getByTestId("step-ingest")).toHaveAttribute("data-status", "ok");
      await expect(page.getByTestId("step-finalize")).toHaveAttribute("data-status", "ok");

      expect(briefRequests).toHaveLength(1);
      expect(briefRequests[0].article_ids).toEqual(["a_disc_3", "a_disc_1"]);
      expect(briefRequests[0].profile.interests.length).toBeGreaterThanOrEqual(1);

      // Citation click scrolls & highlights 0-based sentence
      const result = makeSelectedArticlesResult(briefRequests[0].article_ids ?? []);
      const supported = result.items[0].claims[0];
      await citation(page, supported.id, supported.evidence[0]).click();
      await expectActiveSentence(page, supported.evidence[0]);
      await expect(page.getByTestId("export-copy-md")).toBeEnabled();

      // Back to Discover preserves feed cleanly
      await page.getByTestId("detail-back-btn").click();
      await expect(page.getByTestId("discover-grid")).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });

    test("recovers from 422 invalid_request on article_ids verify by clearing selection and refreshing Discover", async ({ page }) => {
      let discoverCount = 0;
      await mockHealth(page);
      await page.route("**/api/discover*", (route) => {
        discoverCount += 1;
        return route.fulfill({ json: makeDiscoverResponse("for_you") });
      });
      await page.route("**/api/briefs/stream", (route) =>
        route.fulfill({
          status: 422,
          json: {
            error: {
              code: "invalid_request",
              message: "One or more selected articles are unavailable. Fields: article_ids.",
            },
          },
        }),
      );

      await gotoWorkbench(page, theme);
      await expect(page.getByTestId("discover-grid")).toBeVisible();
      await page.getByTestId("discover-select-a_disc_1").check();
      await page.getByTestId("discover-select-a_disc_2").check();
      await page.getByTestId("discover-verify-selected-btn").click();

      const banner = page.getByTestId("error-banner");
      await expect(banner).toContainText("không còn hợp lệ hoặc đã hết hạn lưu trữ");
      const beforeRefresh = discoverCount;
      await page.getByTestId("detail-refresh-discover-btn").click();
      await expect.poll(() => discoverCount).toBeGreaterThan(beforeRefresh);
      await expect(page.getByTestId("discover-grid")).toBeVisible();
      await expect(page.getByTestId("discover-basket-bar")).toHaveCount(0);
    });

    test("PersonalizationDrawer sends only server source IDs (B1), separates languages, and clears basket on filter change", async ({ page }) => {
      const discoverUrls: string[] = [];
      const briefRequests: BriefRequest[] = [];
      await mockHealth(page);
      await page.route("**/api/discover*", (route) => {
        discoverUrls.push(route.request().url());
        return route.fulfill({ json: makeDiscoverResponse("for_you") });
      });
      await page.route("**/api/briefs/stream", (route) => {
        const request = route.request().postDataJSON() as BriefRequest;
        briefRequests.push(request);
        const result = makeSelectedArticlesResult(request.article_ids ?? []);
        return route.fulfill({ contentType: "text/event-stream", body: sseForResult(result) });
      });

      await gotoWorkbench(page, theme);
      await expect(page.getByTestId("discover-grid")).toBeVisible();
      await page.getByTestId("discover-select-a_disc_1").check();
      await expect(page.getByTestId("discover-basket-bar")).toBeVisible();

      await page.getByTestId("personalize-btn").click();
      const drawer = page.getByTestId("personalize-drawer");
      await expect(drawer).toBeVisible();

      if (page.viewportSize()!.width === 390) {
        await expectMobileTargets(drawer);
      }

      // Only server source IDs from /api/corpus/stats are listed (never client slugs like hf-blog)
      const serverId = sampleCorpusStats.sources[0].source_id;
      await expect(page.getByTestId(`personalize-source-${serverId}`)).toBeVisible();
      await expect(page.getByTestId("personalize-source-hf-blog")).toHaveCount(0);
      await page.getByTestId(`personalize-source-${serverId}`).locator("input").check();

      // Article language = Tất cả (omits language param), Output language = en, Days = 30
      await page.getByTestId("article-lang-all").click();
      await page.getByTestId("output-lang-en").click();
      await page.getByTestId("horizon-days-30").click();
      await page.getByTestId("personalize-apply-btn").click();

      await expect(drawer).toHaveCount(0);
      // Basket cleared on filter change
      await expect(page.getByTestId("discover-basket-bar")).toHaveCount(0);
      // Guest edits never touch localStorage
      expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);

      await expect.poll(() => {
        const last = new URL(discoverUrls.at(-1)!);
        return {
          sourceIds: last.searchParams.getAll("source_id"),
          languages: last.searchParams.getAll("language"),
          days: last.searchParams.get("days"),
        };
      }).toEqual({
        sourceIds: [serverId],
        languages: [],
        days: "30",
      });

      // Verify card uses output language="en" and server source_id
      await page.getByTestId("discover-verify-a_disc_1").click();
      await expect(page.getByTestId("split-workbench")).toBeVisible();
      expect(briefRequests[0].options?.language).toBe("en");
      expect(briefRequests[0].profile.filters?.source_ids).toEqual([serverId]);
      expect(briefRequests[0].profile.filters?.languages).toBeUndefined();

      // Mobile drawer check
      if (page.viewportSize()!.width === 390) {
        await openMobileRail(page);
        await expectMobileTargets(page.getByTestId("left-rail"));
        await page.keyboard.press("Escape");
      }
      await expectNoHorizontalOverflow(page);
    });
  });
}
