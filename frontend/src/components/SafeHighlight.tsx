import { Fragment } from "react";
import { splitHighlightedText } from "../lib/highlight.ts";

interface SafeHighlightProps {
  text: string;
  keywords: readonly string[];
  className?: string;
}

export function SafeHighlight({ text, keywords, className }: SafeHighlightProps) {
  const segments = splitHighlightedText(text, keywords);

  return (
    <span className={className}>
      {segments.map((segment, index) =>
        segment.highlighted ? (
          <mark
            key={`${index}-${segment.text}`}
            className="kw-mark"
          >
            {segment.text}
          </mark>
        ) : (
          <Fragment key={`${index}-${segment.text.slice(0, 12)}`}>{segment.text}</Fragment>
        ),
      )}
    </span>
  );
}
