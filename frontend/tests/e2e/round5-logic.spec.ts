import { expect, test } from "@playwright/test";
import { expandStepper, gotoWorkbench, mockHealth, mockResult, openByok, usePageChecks } from "./workbench.ts";

usePageChecks(test);

test("keeps the BYOK draft and restores visible focus after resizing (FE-44)", async ({ page }) => {
  await mockHealth(page);
  await page.goto("/");
  const initial = page.viewportSize()!;
  const startMobile = initial.width < 900;
  await openByok(page);
  const model = page.getByTestId("byok-model-input");
  const key = page.getByTestId("byok-api-key-input");
  await model.fill("draft-model");
  await key.fill("fixture-key-for-viewport-test");
  await page.setViewportSize(startMobile ? { width: 1440, height: 900 } : { width: 390, height: 844 });
  const fallback = page.getByTestId(startMobile ? "rail-engine-btn" : "mobile-menu-btn");
  await expect(fallback).toBeVisible();
  await expect(page.locator(".left-rail")).toHaveJSProperty("inert", !startMobile);
  await expect(model).toHaveValue("draft-model");
  await expect(key).toHaveValue("fixture-key-for-viewport-test");
  await page.getByTestId("byok-close-btn").click();
  await expect(fallback).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  test(`lays out the complete step labels at 390 px in ${theme} mode (FE-47)`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "e2e:mobile", "Measures narrow cards");
    await mockHealth(page);
    await mockResult(page);
    await gotoWorkbench(page, theme);
    await page.getByTestId("synthesize-btn").click();
    await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
    await expandStepper(page);

    for (const width of [390, 500, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      for (const [node, detail] of [["editor", "vòng 1 · 33 ms"], ["verifier", "vòng 2 · 41 ms"]]) {
        const step = page.getByTestId(`step-${node}`);
        await expect(step.locator(".sse-node-ms")).toHaveText(detail);
        if (width !== 390) continue;
        await expect.poll(() => step.evaluate((card) => {
          const label = card.querySelector<HTMLElement>(".sse-node-label")!;
          const meta = card.querySelector<HTMLElement>(".sse-node-ms")!;
          return label.clientWidth > 0 && label.scrollWidth <= label.clientWidth
            && meta.getBoundingClientRect().top >= label.getBoundingClientRect().bottom
            && card.scrollWidth <= card.clientWidth;
        })).toBe(true);
      }
    }
  });
}
