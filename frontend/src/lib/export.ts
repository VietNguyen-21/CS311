import type { BriefResult, DigestItemView } from "../api/types.ts";

export type ExportedBriefJson = Omit<BriefResult, "trace">;

export function canExportBrief(result: BriefResult | null): result is BriefResult {
  return result !== null && result.verified === true;
}

export function buildExportJson(result: BriefResult): ExportedBriefJson {
  const { trace: _removedTrace, ...rest } = result;
  void _removedTrace;

  const sanitizedItems: DigestItemView[] = result.items.map((item) => ({
    ...item,
    claims: item.claims.filter((claim) => claim.published === true),
    contradicted_claims: [],
  }));

  return {
    ...rest,
    items: sanitizedItems,
  };
}

export function serializeExportJson(result: BriefResult): string {
  if (!result.verified) {
    throw new Error("export_unverified");
  }
  return JSON.stringify(buildExportJson(result), null, 2);
}

export function getExportMarkdown(result: BriefResult): string {
  if (!result.verified) {
    throw new Error("export_unverified");
  }
  return result.export_markdown;
}

export function markdownFilename(runId: string): string {
  const safeId = runId.replace(/[^A-Za-z0-9._-]/g, "_") || "brief";
  return `veribrief-${safeId}.md`;
}

export function jsonFilename(runId: string): string {
  const safeId = runId.replace(/[^A-Za-z0-9._-]/g, "_") || "brief";
  return `veribrief-${safeId}.json`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
