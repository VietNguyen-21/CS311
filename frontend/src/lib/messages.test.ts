import { describe, expect, it } from "vitest";

import { collectDisplayWarnings } from "./messages.ts";

describe("collectDisplayWarnings", () => {
  it("keeps the original language warning alongside the disabled verification warning", () => {
    const translation = "Vietnamese translation needs an LLM API key. English text was retained.";
    const verification = "ABLATION: verification is disabled; output is explicitly unverified.";
    const warnings = collectDisplayWarnings(
      [
        { code: "translation_requires_byok", message: translation },
        { code: "verification_disabled", message: verification },
      ],
      [translation, verification],
    );

    expect(warnings.map(({ code, message }) => [code, message])).toEqual([
      ["translation_requires_byok", "Chế độ Local giữ nguyên ngôn ngữ gốc."],
      ["verification_disabled", "Thử nghiệm tắt kiểm chứng: kết quả đầu ra ở trạng thái chưa được kiểm chứng."],
    ]);
  });
});
