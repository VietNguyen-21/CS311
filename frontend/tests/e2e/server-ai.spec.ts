import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { BriefRequest } from "../../src/api/types.ts";
import { configuredStudioLlm, encodeFrames, makeResult, pasteText, sseForResult, successfulSse } from "../fixtures.ts";
import { expandStepper, expectNoHorizontalOverflow, gotoWorkbench, mockHealth, mockResult, openByok, openMobileRail, railClick, usePageChecks } from "./workbench.ts";

usePageChecks(test);

async function observeRuns(page: Page, responseForRun: (index: number) => string = successfulSse) {
  const runs: { options: BriefRequest["options"]; headers: Record<string, string> }[] = [];
  await page.route("**/api/briefs/stream", async (route) => {
    const request = route.request();
    const { options } = request.postDataJSON() as BriefRequest;
    runs.push({ options, headers: request.headers() });
    await route.fulfill({ contentType: "text/event-stream", body: responseForRun(runs.length - 1) });
  });
  return runs;
}

test("ADLC groups default Gemini runs from both actions and a Local run by submitted engine", async ({ page }) => {
  await mockHealth(page, true, configuredStudioLlm);
  const runs = await observeRuns(page, (index) => {
    const backend = index === 3 ? "local" : "llm";
    return sseForResult({
      ...makeResult(),
      run_id: `run_adlc_${index}`,
      run_mode: backend === "local" ? "local" : "byok",
      backend,
      verification_backend: backend,
    });
  });
  await gotoWorkbench(page, "light");
  await railClick(page, "dev-studio-btn");
  const quickRun = page.getByTestId("dev-quick-run-btn");
  const result = page.getByTestId("stepper-status-text");
  const complete = (engine: string) => expect(result).toContainText(new RegExp(`Đã hoàn tất.*${engine}`));

  await quickRun.click();
  await complete("Gemini");
  await page.getByTestId("dev-tab-inputs").click();
  await page.locator("#paste-single-text").fill(pasteText);
  await page.getByTestId("dev-submit-inputs-btn").click();
  await complete("Gemini");
  await page.getByTestId("dev-tab-overrides").click();
  await page.getByTestId("dev-toggle-verify").click();
  await quickRun.click();
  await complete("Gemini");
  await page.getByTestId("dev-toggle-verify").click();
  await page.getByTestId("dev-provider-select").selectOption("local");
  await quickRun.click();
  await complete("Local");

  expect(runs).toHaveLength(4);
  for (const run of runs.slice(0, 3)) expectNoLlmOverrides(run);
  expect(runs[2].options?.verify).toBe(false);
  expect(runs[3].options?.provider).toBe("local");
  await page.getByTestId("dev-tab-adlc").click();
  const dashboard = page.getByTestId("dev-adlc-panel");
  const series = (name: string) => dashboard.getByRole("button", { name, exact: true });
  await series("Gemini · gemini-3.5-flash-lite · llm/lsa").click();
  await expect(dashboard.getByTestId("adlc-run-run_adlc_0")).toBeVisible();
  await expect(dashboard.getByTestId("adlc-run-run_adlc_1")).toBeVisible();
  await series("Gemini · gemini-3.5-flash-lite · llm/lsa-noverify").click();
  await expect(dashboard.getByTestId("adlc-run-run_adlc_2")).toBeVisible();
  await series("Local · local/lsa").click();
  await expect(dashboard.getByTestId("adlc-run-run_adlc_3")).toBeVisible();
});

test("ADLC labels a run with missing provider metadata as server default", async ({ page }) => {
  await mockHealth(page, true, {});
  await observeRuns(page);
  await gotoWorkbench(page, "light");
  await railClick(page, "dev-studio-btn");
  await page.getByTestId("dev-quick-run-btn").click();
  await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
  await page.getByTestId("dev-tab-adlc").click();
  await expect(page.getByTestId("dev-adlc-panel").getByRole("button", { name: "Mặc định server · local/lsa" })).toBeVisible();
});

test("Studio hides URL-shaped model labels while preserving the BYOK model header", async ({ page }) => {
  const urlModel = "https://fixture.invalid/path";
  const defaultModel = "//fixture.invalid/default";
  await mockHealth(page, true, { ...configuredStudioLlm, default_model: defaultModel });
  const runs = await observeRuns(page);
  await page.route("**/api/byok/probe", (route) => route.fulfill({
    json: { ok: true, provider_host: "fixture.invalid", model: urlModel, model_listed: true, latency_ms: 5 },
  }));
  await gotoWorkbench(page, "light");
  await railClick(page, "dev-studio-btn");
  const studio = page.getByTestId("dev-studio-workspace");
  await expect(page.getByTestId("dev-provider-helper")).toContainText("Gemini");
  await expect(studio).not.toContainText(defaultModel);

  await openByok(page);
  await page.getByTestId("byok-api-key-input").fill("fixture-key-for-model-label");
  await page.getByTestId("byok-model-input").fill(urlModel);
  const modal = page.getByTestId("byok-modal");
  await expect(modal).not.toContainText(urlModel);
  await page.getByTestId("byok-probe-btn").click();
  await expect(modal).toContainText("Kết nối thành công");
  await expect(modal).not.toContainText(urlModel);
  await page.getByTestId("byok-save-btn").click();
  await expect(page.getByTestId("dev-quick-engine")).toHaveText("Xử lý bằng BYOK · LLM");
  await expect(page.getByTestId("toast-host")).not.toContainText(urlModel);
  await page.getByTestId("dev-quick-run-btn").click();
  await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
  expect(runs[0].headers["x-llm-model"]).toBe(urlModel);
  await page.getByTestId("dev-tab-adlc").click();
  await expect(studio).not.toContainText(urlModel);
});

test("User provider errors give server recovery advice and Local explains the language fallback", async ({ page }) => {
  await mockHealth(page);
  await mockResult(page, encodeFrames([
    ["error", { error: { code: "provider_error", message: "Fixture provider failure.", stage: "writer" } }],
    ["done", { status: "failed", duration_ms: 10 }],
  ]));
  await gotoWorkbench(page, "light");
  await page.getByTestId("synthesize-btn").click();
  const error = page.getByTestId("error-banner");
  await expect(error).toContainText(/AI máy chủ.*thử lại.*quản trị viên/i);
  await expect(error).not.toContainText(/khóa|Base URL|mô hình/i);

  await mockResult(page, sseForResult(makeResult(), [
    ["warning", {
      code: "translation_requires_byok",
      message: "Vietnamese translation needs an LLM API key. English text was retained.",
      stage: "finalize",
    }],
  ]));
  await page.getByTestId("synthesize-btn").click();
  await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
  await expandStepper(page);
  const warnings = page.getByTestId("stepper-warnings");
  await expect(warnings).toContainText("Chế độ Local giữ nguyên ngôn ngữ gốc");
  await expect(warnings).not.toContainText(/khóa|Base URL|mô hình/i);
});

test("Clearing Studio BYOK restores the Gemini server settings", async ({ page }) => {
  await mockHealth(page, true, configuredStudioLlm);
  const runs = await observeRuns(page);
  await gotoWorkbench(page, "light");
  await railClick(page, "dev-studio-btn");
  const provider = page.getByTestId("dev-provider-select");
  await provider.selectOption("local");
  await openByok(page);
  await page.getByTestId("byok-api-key-input").fill("fixture-clear-byok-key");
  await page.getByTestId("byok-save-btn").click();
  await openByok(page);
  const serverOption = page.getByTestId("engine-option-local");
  await expect(serverOption).toContainText("cấu hình của máy chủ");
  await expect(serverOption).not.toContainText(/miễn phí|BM25|LSA/i);
  await page.getByTestId("byok-clear-btn").click();
  await expect(page.getByTestId("byok-modal").getByRole("status")).toContainText("Đã trở về cấu hình của máy chủ");
  await page.getByTestId("byok-close-btn").click();
  await expect(provider).toHaveValue("");
  await expect(page.getByTestId("dev-quick-engine")).toContainText("Gemini · gemini-3.5-flash-lite");
  await page.getByTestId("dev-quick-run-btn").click();
  await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
  expectNoLlmOverrides(runs[0]);
});

function expectNoLlmOverrides(run: Awaited<ReturnType<typeof observeRuns>>[number]) {
  expect(run.options).not.toHaveProperty("provider");
  expect(run.options).not.toHaveProperty("model");
  expect(Object.keys(run.headers).filter((name) => name.startsWith("x-llm-"))).toEqual([]);
}

for (const [defaultProvider, override, defaultLabel, overrideLabel] of [
  ["gemini", "local", "Gemini · gemini-3.5-flash-lite", "Local"],
  ["local", "gemini", "Local", "Gemini"],
] as const) {
  test(`Studio displays the ${defaultProvider} input destination and the ${override} quick-run destination before submission`, async ({ page }) => {
    await mockHealth(page, true, {
      ...configuredStudioLlm,
      default_provider: defaultProvider,
      default_model: defaultProvider === "gemini" ? "gemini-3.5-flash-lite" : null,
    });
    const runs = await observeRuns(page);
    await gotoWorkbench(page, "light");
    await railClick(page, "dev-studio-btn");
    await page.getByTestId("dev-provider-select").selectOption(override);
    await page.getByTestId("dev-tab-inputs").click();
    await page.locator("#paste-single-text").fill(pasteText);

    const input = page.getByTestId("dev-submit-inputs-btn");
    const quickRun = page.getByTestId("dev-quick-run-btn");
    await expect(input).toHaveAccessibleDescription(`Xử lý bằng ${defaultLabel}`);
    await expect(quickRun).toHaveAccessibleDescription(`Xử lý bằng ${overrideLabel}`);
    await expect(page.getByTestId("dev-input-engine")).toBeVisible();
    await expect(page.getByTestId("dev-quick-engine")).toBeVisible();
    await expect(page.getByTestId("stepper-status-text")).toContainText(defaultLabel);

    await input.click();
    await expect(page.getByTestId("stepper-status-text")).toContainText(`Đã hoàn tất 11/11 bước LangGraph · ${defaultLabel}`);
    expect(runs).toHaveLength(1);
    expectNoLlmOverrides(runs[0]);
    await quickRun.click();
    await expect.poll(() => runs.length).toBe(2);
    expect(runs[1].options?.provider).toBe(override);
  });
}

for (const theme of ["light", "dark"] as const) {
  test.describe(theme, () => {
    test("User UI exposes server status and sends a server-default request", async ({ page }) => {
      await mockHealth(page);
      const runs = await observeRuns(page);
      await gotoWorkbench(page, theme);
      await openMobileRail(page);
      const status = page.getByRole("status", { name: "AI Máy chủ (Mặc định)" });
      await expect(status.locator(".util-title")).toHaveText("AI Máy chủ (Mặc định)");
      await expect(status.locator(".util-title")).toBeVisible();
      if (await page.getByTestId("mobile-menu-btn").isVisible()) {
        await page.keyboard.press("Escape");
      }
      for (const id of ["dev-byok-btn", "byok-modal", "dev-provider-select", "dev-model-input"]) {
        await expect(page.getByTestId(id)).toHaveCount(0);
      }
      await expect(page.getByRole("button", { name: /BYOK|khóa API/i })).toHaveCount(0);

      await page.getByTestId("synthesize-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      expect(runs).toHaveLength(1);
      expectNoLlmOverrides(runs[0]);
    });

    test("User UI explains an unavailable default before sending a request", async ({ page }) => {
      await mockHealth(page, false, { server_ai: false });
      const runs = await observeRuns(page);
      await gotoWorkbench(page, theme);
      const notice = page.getByTestId("server-ai-unavailable-notice");
      await expect(notice).toBeVisible();
      await expect(notice).toContainText("AI máy chủ chưa được cấu hình");
      const synthesize = page.getByTestId("synthesize-btn");
      await expect(synthesize).toBeDisabled();
      await expect(synthesize).toHaveAccessibleDescription(/AI máy chủ chưa được cấu hình/);
      expect(runs).toHaveLength(0);
    });

    test("Studio submits explicit providers and model IDs, and clears them for the server default", async ({ page }) => {
      await mockHealth(page, true, configuredStudioLlm);
      const runs = await observeRuns(page);
      await gotoWorkbench(page, theme);
      await railClick(page, "dev-studio-btn");
      const provider = page.getByRole("combobox", { name: "Server Provider" });
      const model = page.getByRole("textbox", { name: "Model ID" });
      const quickRun = page.getByTestId("dev-quick-run-btn");
      const complete = () => expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      await expect(page.getByTestId("dev-provider-helper")).toContainText("Gemini · gemini-3.5-flash-lite");
      await expect(provider.getByRole("option", { name: /Groq.*chưa cấu hình/ })).toBeDisabled();
      await expect(provider.getByRole("option", { name: "Gemini" })).toBeEnabled();
      await expect(provider.getByRole("option", { name: "OpenAI" })).toBeEnabled();

      await provider.selectOption("openai");
      await quickRun.click();
      await complete();
      expect(runs[0].options?.provider).toBe("openai");
      expect(runs[0].options).not.toHaveProperty("model");

      const miniPreset = page.getByTestId("dev-model-preset-gpt-4.1-mini");
      await miniPreset.click();
      await expect(miniPreset).toHaveAttribute("aria-pressed", "true");
      await expect(model).toHaveValue("gpt-4.1-mini");
      await quickRun.click();
      await complete();
      expect(runs[1].options).toMatchObject({ provider: "openai", model: "gpt-4.1-mini" });

      const customModel = "team/custom.v2:2026-12_test";
      await model.fill(customModel);
      await quickRun.click();
      await complete();
      expect(runs[2].options).toMatchObject({ provider: "openai", model: customModel });
      await expect(page.getByTestId("stepper-status-text")).toContainText(`OpenAI · ${customModel}`);

      for (const invalid of ["model with spaces", "a".repeat(101), "https://fixture.invalid/path", "//fixture.invalid/path"]) {
        await model.fill(invalid);
        await expect(model).toHaveAttribute("aria-invalid", "true");
        await expect(page.getByTestId("dev-model-error")).toBeVisible();
        await quickRun.click();
        await expect(page.getByTestId("dev-error-banner")).toContainText("invalid_request");
        await expect(page.getByTestId("export-download-json")).toHaveCount(0);
        expect(runs).toHaveLength(3);
      }

      await provider.selectOption("local");
      await expect(model).toBeDisabled();
      await expect(model).toHaveValue("");
      await quickRun.click();
      await complete();
      expect(runs[3].options?.provider).toBe("local");
      expect(runs[3].options).not.toHaveProperty("model");

      await provider.selectOption({ label: "Mặc định server" });
      await quickRun.click();
      await complete();
      expect(runs).toHaveLength(5);
      expectNoLlmOverrides(runs[4]);
      await expectNoHorizontalOverflow(page);
    });

    test("Studio BYOK excludes server overrides and stays out of User requests", async ({ page }) => {
      await mockHealth(page, true, configuredStudioLlm);
      const runs = await observeRuns(page);
      await gotoWorkbench(page, theme);
      await railClick(page, "dev-studio-btn");
      const provider = page.getByTestId("dev-provider-select");
      const model = page.getByTestId("dev-model-input");
      await provider.selectOption("openai");
      await model.fill("studio-model");
      await openByok(page);
      const marker = "fixture-studio-byok-only";
      await page.getByTestId("byok-api-key-input").fill(marker);
      await page.getByTestId("byok-save-btn").click();
      await expect(page.getByTestId("dev-byok-active-note")).toBeVisible();
      await expect(provider).toBeDisabled();
      await expect(model).toBeDisabled();
      await page.getByTestId("dev-tab-inputs").click();
      await expect(page.getByTestId("dev-submit-inputs-btn")).toHaveAccessibleDescription(/Xử lý bằng BYOK/);
      await page.locator("#paste-single-text").fill(pasteText);
      await page.getByTestId("dev-submit-inputs-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      expect(runs[0].headers["x-llm-api-key"]).toBe(marker);
      expect(runs[0].options).not.toHaveProperty("provider");
      expect(runs[0].options).not.toHaveProperty("model");

      await page.getByTestId("dev-quick-run-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      expect(runs[1].headers["x-llm-api-key"]).toBe(marker);
      expect(runs[1].options).not.toHaveProperty("provider");
      expect(runs[1].options).not.toHaveProperty("model");

      await page.getByTestId("dev-exit-btn").click();
      for (const id of ["dev-byok-btn", "dev-provider-select", "dev-model-input"]) {
        await expect(page.getByTestId(id)).toHaveCount(0);
      }
      await page.getByTestId("synthesize-btn").click();
      await expect(page.getByTestId("stepper-status-text")).toContainText("Đã hoàn tất");
      expect(runs).toHaveLength(3);
      expectNoLlmOverrides(runs[2]);
    });
  });
}
