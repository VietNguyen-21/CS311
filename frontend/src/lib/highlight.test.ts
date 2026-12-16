import { describe, expect, it } from "vitest";
import { splitHighlightedText } from "./highlight.ts";
import { safeHttpUrl, validateWebUrl } from "./urls.ts";

describe("splitHighlightedText", () => {
  it("escapes regex metacharacters and matches Unicode case-insensitively", () => {
    const segments = splitHighlightedText(
      "Đánh giá C++ và bảo mật AI trên GPT-4.1.",
      ["c++", "bảo mật ai", "gpt-4.1"],
    );

    const highlighted = segments.filter((s) => s.highlighted).map((s) => s.text);
    expect(highlighted).toEqual(["C++", "bảo mật AI", "GPT-4.1"]);
    expect(segments.map((s) => s.text).join("")).toBe(
      "Đánh giá C++ và bảo mật AI trên GPT-4.1.",
    );
  });

  it("returns original text untouched when keywords are empty", () => {
    expect(splitHighlightedText("<script>alert(1)</script>", [])).toEqual([
      { text: "<script>alert(1)</script>", highlighted: false },
    ]);
  });
});

describe("safeHttpUrl and validateWebUrl", () => {
  it("allows http/https and rejects veribrief:// and javascript: URLs", () => {
    expect(safeHttpUrl("https://example.com/post")).toBe("https://example.com/post");
    expect(safeHttpUrl("veribrief://paste/a_123")).toBeNull();
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(validateWebUrl("https://example.com/a")).toBeNull();
    expect(validateWebUrl("ftp://example.com/a")).not.toBeNull();
  });
});
