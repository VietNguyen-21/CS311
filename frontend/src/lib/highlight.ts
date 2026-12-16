export interface HighlightSegment {
  text: string;
  highlighted: boolean;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function splitHighlightedText(
  text: string,
  keywords: readonly string[],
): HighlightSegment[] {
  if (!text) {
    return [];
  }

  const normalized = Array.from(
    new Set(
      keywords
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ).sort((a, b) => b.length - a.length);

  if (normalized.length === 0) {
    return [{ text, highlighted: false }];
  }

  const pattern = normalized.map(escapeRegExp).join("|");
  const regex = new RegExp(`(${pattern})`, "giu");

  const segments: HighlightSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(regex)) {
    const start = match.index;
    const matchedText = match[0];
    if (matchedText.length === 0) {
      continue;
    }
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), highlighted: false });
    }
    segments.push({ text: matchedText, highlighted: true });
    lastIndex = start + matchedText.length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), highlighted: false });
  }

  return segments.length > 0 ? segments : [{ text, highlighted: false }];
}
