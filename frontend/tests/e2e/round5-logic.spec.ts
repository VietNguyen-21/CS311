import { expect, test } from "@playwright/test";
import { mockHealth, openByok, usePageChecks } from "./workbench.ts";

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
