import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { Locator, Page, test as playwrightTest } from "@playwright/test";
import type { DiscoverTopic, Evidence, HealthLlm } from "../../src/api/types.ts";
import { health, makeDiscoverResponse, makeRetrieveResponse, pasteText, sampleCorpusStats, successfulSse } from "../fixtures.ts";

export async function fillPaste(page: Page) {
  await openDevInputs(page);
  await page.locator("#paste-single-text").fill(pasteText);
  await page.locator("#dev-interests-input").fill("RAG");
}

export function citation(page: Page, claimId: string, evidence: Evidence) {
  return page.getByTestId(`citation-${claimId}-${evidence.article_id}-${evidence.sentence_id}`);
}

export function sourceSentence(page: Page, evidence: Evidence) {
  return page.getByTestId(`source-${evidence.article_id}`)
    .locator(`[data-sentence-id="${evidence.sentence_id}"]`);
}

export async function insideSourceViewport(sentence: Locator) {
  return sentence.evaluate((target) => {
    const source = target.closest<HTMLElement>('[data-testid^="source-"]');
    if (!source) throw new Error("Source sentence has no scroll container");
    const row = target.getBoundingClientRect();
    const pane = source.getBoundingClientRect();
    const top = pane.top + source.clientTop;
    return row.height > 0 && row.top >= top - 1 && row.bottom <= top + source.clientHeight + 1;
  });
}

export async function expectActiveSentence(page: Page, evidence: Evidence) {
  const sentence = sourceSentence(page, evidence);
  await expect(sentence).toHaveAttribute("data-active", "true");
  await expect(sentence.locator(".sentence-text")).toHaveText(evidence.quote);
  await expect.poll(() => insideSourceViewport(sentence)).toBe(true);
  await expect(sentence).toBeInViewport({ ratio: 0.95 });
}

export async function openDevInputs(page: Page) {
  await railClick(page, "dev-studio-btn");
  await page.getByTestId("dev-tab-inputs").click();
}

export async function expandStepper(page: Page) {
  const toggle = page.getByTestId("stepper-toggle-btn");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
}

export async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const root = document.documentElement;
    const boxes = [root, ...document.querySelectorAll<HTMLElement>(
      ".glass-surface, .editorial-surface, .discover-card, .source-doc, .modal, .filter-popover, .search-panel, .personalize-drawer",
    )];
    return boxes.filter((box) => box.clientWidth > 0 && box.scrollWidth > box.clientWidth + (box === root ? 0 : 1))
      .map((box) => ({ box: box.dataset.testid ?? box.className ?? box.tagName,
        width: box.clientWidth, content: box.scrollWidth }));
  })).toEqual([]);
}

export function usePageChecks(test: typeof playwrightTest, expectedResourceErrors: readonly (number | string)[] = []) {
  const errors = new WeakMap<Page, string[]>();
  test.beforeEach(({ page }) => {
    const messages: string[] = [];
    errors.set(page, messages);
    page.on("pageerror", (error) => messages.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !expectedResourceErrors.some((error) => typeof error === "number"
        ? message.text().startsWith(`Failed to load resource: the server responded with a status of ${error} `)
        : message.text() === `Failed to load resource: ${error}`,
      )) messages.push(message.text());
    });
  });
  test.afterEach(async ({ page }) => {
    await expectNoHorizontalOverflow(page);
    expect(errors.get(page)).toEqual([]);
  });
}

export async function openMobileRail(page: Page) {
  const menu = page.getByTestId("mobile-menu-btn");
  const shell = page.getByTestId("app-shell");
  if (await menu.isVisible() && !(await shell.getAttribute("class"))?.includes("mobile-rail-open")) {
    await menu.click();
  }
}

export async function railClick(page: Page, id: string) {
  await openMobileRail(page);
  await page.getByTestId(id).click();
}

export async function openByok(page: Page) {
  if (!(await page.getByTestId("dev-studio-workspace").isVisible())) {
    await railClick(page, "dev-studio-btn");
  }
  await page.getByTestId("dev-tab-overrides").click();
  await page.getByTestId("dev-byok-btn").click();
  await page.getByTestId("engine-option-byok").click();
}

export type Theme = "light" | "dark";

export async function gotoWorkbench(page: Page, theme: Theme) {
  await page.emulateMedia({ colorScheme: theme });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

export async function verifyFirstDiscoverCard(page: Page) {
  const cardBtn = page.getByTestId("discover-verify-a_disc_1");
  await expect(cardBtn).toBeVisible();
  await cardBtn.click();
}

export const defaultCorpusStats = sampleCorpusStats;

const defaultStorageStatus = {
  coverage: defaultCorpusStats,
  tables: { articles: 0, sources: 0, runs: 0, crawl_cache: 0, feedback: 0, profiles: 0 },
  deployment: {
    storage_backend: "memory",
    db_configured: false,
    supabase_host: null,
    pooler_port: null,
    transaction_pooler: false,
    auth_enabled: false,
    public_supabase_url: null,
    server_keys_status: {
      gemini: "missing",
      groq: "missing",
      openai: "missing",
      cron_secret: "missing",
      service_role: "missing",
    },
  },
};

export async function mockDiscover(page: Page) {
  await page.route("**/api/discover*", (route) => {
    const url = new URL(route.request().url());
    const topic = (url.searchParams.get("topic") ?? "for_you") as DiscoverTopic;
    return route.fulfill({ json: makeDiscoverResponse(topic) });
  });
  await page.route("**/api/retrieve", (route) => {
    const body = route.request().postDataJSON() as { query?: string } | null;
    return route.fulfill({ json: makeRetrieveResponse(body?.query ?? "rag") });
  });
}

export async function mockHealth(page: Page, devMode = false, llm?: HealthLlm) {
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ...health(devMode, llm), auth: { enabled: false } } }));
  await page.route("**/api/corpus/stats", (route) =>
    route.fulfill({ json: defaultCorpusStats }));
  await mockDiscover(page);
  if (devMode) {
    await page.route("**/api/dev/metrics/adlc?*", (route) => route.fulfill({ json: { series: [] } }));
    await page.route("**/api/dev/storage/status", (route) => route.fulfill({ json: defaultStorageStatus }));
  }
}

export async function mockResult(page: Page, body = successfulSse()) {
  await page.route("**/api/briefs/stream", (route) =>
    route.fulfill({ contentType: "text/event-stream", body }));
}

export async function capture(page: Page, state: string) {
  const dir = process.env.VERIBRIEF_P5_SCREEN_DIR;
  if (!dir) return;
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("Screenshot requires a fixed viewport");
  await mkdir(dir, { recursive: true });
  const theme = await page.locator("html").getAttribute("data-theme");
  await page.screenshot({ animations: "disabled", path: join(dir, `${viewport.width}x${viewport.height}-${theme}-${state}.png`) });
}

export async function expectMobileTargets(scope: Locator) {
  await expect(scope).toBeVisible();
  const controls = scope.locator("button:visible, a[href]:visible, input:not([type=file]):visible, select:visible, textarea:visible");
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
  expect(sizes.filter(({ width, height }) => width < 43.99 || height < 43.99)).toEqual([]);
}

export async function expectContrast(target: Locator, pseudo: string | null = null) {
  const ratio = await target.evaluate((element, selector) => {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");

    const foreground = getComputedStyle(element, selector);
    ctx.globalAlpha = selector ? Number(foreground.opacity) : 1;
    ctx.fillStyle = foreground.color;
    ctx.fillRect(0, 0, 1, 1);
    ctx.globalAlpha = 1;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(0, 0, 2, 1);
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = "rgb(0 0 0 / " + style.opacity + ")";
      ctx.fillRect(0, 0, 2, 1);
    }
    const pixels = ctx.getImageData(0, 0, 2, 1).data;
    const luminance = (offset: number) => {
      const [r, g, b] = pixels.slice(offset, offset + 3);
      const linear = (channel: number) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    const text = luminance(0);
    const background = luminance(4);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  }, pseudo);
  expect(ratio, "Contrast of " + target.toString() + (pseudo ?? "")).toBeGreaterThanOrEqual(4.5);
}
