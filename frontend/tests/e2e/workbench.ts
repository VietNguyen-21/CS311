import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import type { Evidence } from "../../src/api/types.ts";
import { pasteText } from "../fixtures.ts";

export async function fillPaste(page: Page) {
  await page.getByLabel("Nội dung văn bản nguồn").fill(pasteText);
  await page.getByLabel(/Chủ đề quan tâm/).fill("RAG");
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
  await expect(sentence.locator("span").last()).toHaveText(evidence.quote);
  await expect.poll(() => insideSourceViewport(sentence)).toBe(true);
  await expect(sentence).toBeInViewport({ ratio: 0.95 });
}
