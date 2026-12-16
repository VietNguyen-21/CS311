import { expect, test } from "@playwright/test";
import { makeResult, pasteText } from "../fixtures.ts";
import { expandStepper, gotoWorkbench, mockHealth, mockResult, openByok, openDevInputs, railClick, usePageChecks } from "./workbench.ts";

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

test("out-of-range Studio inputs clear the previous reader without posting (FE-39)", async ({ page }) => {
  await mockHealth(page, true);
  await mockResult(page);
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/briefs/stream")) posts += 1;
  });
  await page.goto("/");
  await railClick(page, "dev-studio-btn");
  await page.getByTestId("dev-quick-run-btn").click();
  await expect(page.getByTestId("export-download-json")).toBeEnabled();
  await page.getByTestId("dev-tab-inputs").click();
  await page.locator("#dev-topk-input").fill("21");
  await page.getByTestId("dev-submit-inputs-btn").click();
  await expect(page.getByTestId("dev-error-banner")).toContainText("invalid_request");
  await expect(page.getByTestId("split-workbench")).toHaveCount(0);
  await expect(page.getByTestId("export-download-json")).toHaveCount(0);
  expect(posts).toBe(1);
});

test("rejects a partial publication date and accepts blank and complete dates (FE-49)", async ({ page }) => {
  await mockHealth(page, true);
  await mockResult(page);
  const posts: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/briefs/stream")) {
      posts.push(request.postDataJSON());
    }
  });
  await page.goto("/");
  await openDevInputs(page);
  await page.getByTestId("paste-mode-articles").click();
  await page.getByLabel("Nội dung *", { exact: true }).fill(pasteText);
  const submit = page.getByTestId("dev-submit-inputs-btn");
  await submit.click();
  await expect(page.getByTestId("export-download-json")).toBeEnabled();
  expect(posts).toHaveLength(1);

  const date = page.getByLabel("Thời gian xuất bản (tùy chọn, đổi sang UTC)");
  const futureDate = "2030-06-10T10:10";
  await date.fill(futureDate);
  await date.blur();
  await date.focus();
  for (let segment = 0; segment < 4; segment += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Backspace");
  await date.blur();
  expect(await date.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true);
  await expect(date).toHaveValue("");

  await submit.click();
  await expect(page.getByTestId("dev-input-error")).toContainText("thời gian xuất bản");
  await expect(page.getByTestId("dev-error-banner")).toContainText("invalid_request");
  await expect(page.getByTestId("stepper-status-text")).toContainText("0/11 bước hoàn tất");
  await expect(page.getByTestId("split-workbench")).toHaveCount(0);
  await expect(page.getByTestId("export-toolbar")).toHaveCount(0);
  expect(posts).toHaveLength(1);

  // Set a complete value before clearing so Chromium explicitly clears every segment.
  await date.fill(futureDate);
  await date.clear();
  expect(await date.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
  await submit.click();
  await expect(page.getByTestId("export-download-json")).toBeEnabled();
  expect(posts).toHaveLength(2);
  expect(posts[1]).toMatchObject({ inputs: [{ origin_type: "paste", articles: [{ content: pasteText.trim() }] }] });
  expect(JSON.stringify(posts[1])).not.toContain("published_at");

  await date.fill(futureDate);
  const publishedAt = await date.evaluate((input: HTMLInputElement) => new Date(input.value).toISOString());
  await submit.click();
  await expect(page.getByTestId("export-download-json")).toBeEnabled();
  expect(posts).toHaveLength(3);
  expect(posts[2]).toMatchObject({ inputs: [{ articles: [{ published_at: publishedAt }] }] });
});

test("locks the annotation draft during save and refresh (FE-50)", async ({ page }) => {
  await mockHealth(page, true);
  await mockResult(page);
  const result = makeResult();
  const row = {
    id: "ann_fixture", run_id: result.run_id, claim_id: result.items[0].claims[0].id,
    label: "incorrect", note: "Kiểm tra nhãn", created_at: result.created_at,
  };
  let releasePost!: () => void;
  let releaseRefresh!: () => void;
  const postGate = new Promise<void>((resolve) => { releasePost = resolve; });
  const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  let lists = 0;
  await page.route("**/api/dev/annotations**", async (route) => {
    if (route.request().method() === "POST") {
      await postGate;
      await route.fulfill({ status: 201, json: row });
    } else if (++lists === 1) {
      await route.fulfill({ json: [] });
    } else {
      await refreshGate;
      await route.fulfill({ json: [row] });
    }
  });

  await page.goto("/");
  await railClick(page, "dev-studio-btn");
  await page.getByTestId("dev-quick-run-btn").click();
  await expect(page.getByTestId("export-download-json")).toBeEnabled();
  await page.getByTestId("dev-tab-annotations").click();
  const claim = page.getByTestId("dev-ann-claim-select");
  const label = page.getByTestId("dev-ann-label-select");
  const note = page.getByTestId("dev-ann-note-input");
  const shortcuts = ["correct", "incorrect", "unsure"].map((choice) => page.getByTestId(`dev-ann-quick-${choice}`));
  const save = page.getByTestId("dev-ann-save-btn");
  const controls = [claim, label, note, ...shortcuts, save];
  const expectLockedDraft = async () => {
    for (const control of controls) await expect(control).toBeDisabled();
    await claim.press("End");
    await label.press("Home");
    await shortcuts[2].press("Space");
    await note.press("KeyX");
    await expect(claim).toHaveValue(row.claim_id);
    await expect(label).toHaveValue(row.label);
    await expect(note).toHaveValue(row.note);
    await expect(page.getByText("Đã lưu nhãn đánh giá vào máy chủ.")).toHaveCount(0);
  };

  await expect(save).toBeEnabled();
  await label.selectOption(row.label);
  await note.fill(row.note);
  try {
    const [posted] = await Promise.all([
      page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/dev/annotations")),
      save.click(),
    ]);
    expect(posted.postDataJSON()).toEqual({ run_id: row.run_id, claim_id: row.claim_id, label: row.label, note: row.note });
    await expectLockedDraft();

    const refreshing = page.waitForRequest((request) => request.url().includes("/api/dev/annotations?"));
    releasePost();
    await refreshing;
    await expectLockedDraft();
  } finally {
    releasePost();
    releaseRefresh();
  }

  await expect(page.getByText("Đã lưu nhãn đánh giá vào máy chủ.")).toBeVisible();
  await expect(page.getByTestId("dev-annotations-panel")).toContainText("Nhãn đã lưu (1)");
  for (const control of controls) await expect(control).toBeEnabled();
  await expect(note).toHaveValue("");
  await claim.selectOption({ index: 1 });
  await expect(claim).not.toHaveValue(row.claim_id);
  await shortcuts[2].click();
  await expect(label).toHaveValue("unsure");
  await note.fill("Ghi chú mới");
  await expect(note).toHaveValue("Ghi chú mới");
});

for (const workspace of ["User", "Studio"] as const) {
  for (const missing of ["interests", "sources"] as const) {
    test(`${workspace} explains missing ${missing} before submitting (FE-51)`, async ({ page }) => {
      await mockHealth(page, true);
      let posts = 0;
      await page.route("**/api/briefs/stream", (route) => {
        posts += 1;
        return route.abort();
      });
      await page.goto("/");
      if (missing === "interests") {
        const chips = page.getByRole("button", { name: /^Gỡ chủ đề quan tâm / });
        while (await chips.count() > 0) await chips.first().click();
      } else {
        await railClick(page, "rail-nav-sources");
        const sources = page.getByRole("switch", { checked: true });
        while (await sources.count() > 0) await sources.first().click();
        if (workspace === "User") {
          await expect(page.getByTestId("synthesize-btn")).toBeDisabled();
          await expect(page.getByTestId("missing-sources-notice")).toHaveText(
            "Vui lòng bật ít nhất 1 nguồn tin công nghệ để tổng hợp bản tin.",
          );
          expect(posts).toBe(0);
          return;
        }
      }

      if (workspace === "Studio") await railClick(page, "dev-studio-btn");
      await page.getByTestId(workspace === "Studio" ? "dev-quick-run-btn" : "synthesize-btn").click();
      const banner = page.getByTestId(workspace === "Studio" ? "dev-error-banner" : "error-banner");
      await expect(banner).toContainText("invalid_request");
      await expect(banner).toContainText(missing === "interests"
        ? "Vui lòng nhập ít nhất 1 chủ đề quan tâm"
        : "Vui lòng bật ít nhất 1 nguồn tin công nghệ");
      expect(posts).toBe(0);
    });
  }
}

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
