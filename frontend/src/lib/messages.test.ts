import { describe, expect, it } from "vitest";

import { NOTICE_CODES, collectDisplayWarnings, formatErrorMessage } from "./messages.ts";

describe("NOTICE_CODES", () => {
  it("contains only the three standing disclaimer codes", () => {
    expect([...NOTICE_CODES].sort()).toEqual([
      "local_verification",
      "supplementary_translation",
      "translation_requires_byok",
    ]);
    expect(NOTICE_CODES.has("fetch_failed")).toBe(false);
    expect(NOTICE_CODES.has("verification_disabled")).toBe(false);
  });
});

describe("collectDisplayWarnings", () => {
  it("localizes the verifier warning from both the stream and the result", () => {
    const message = "The verifier blocked claims with missing, duplicate or invalid source decisions.";
    const warnings = collectDisplayWarnings([{ code: "warning", message }], [message]);

    expect(warnings).toEqual([{
      key: "known:verifier_blocked",
      code: "verifier_blocked",
      message: "Bộ kiểm chứng đã chặn một số nhận định vì thiếu hoặc sai con trỏ câu nguồn; chỉ nhận định hợp lệ được xuất bản.",
    }]);
    expect(NOTICE_CODES.has("verifier_blocked")).toBe(false);
  });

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

describe("formatErrorMessage", () => {
  it.each([
    ["rate_limit", /giới hạn tốc độ \(429\)/i],
    ["timeout", /quá thời gian chờ/i],
    ["schema_error", /định dạng cấu trúc/i],
    ["http_error", /kết nối hoặc phản hồi HTTP/i],
    ["budget", /giới hạn số lần gọi AI/i],
  ] as const)("maps provider_error with error_kind=%s to a clear Vietnamese message", (errorKind, pattern) => {
    const message = formatErrorMessage("provider_error", "raw upstream error", false, errorKind);
    expect(message).toMatch(pattern);
    expect(message).not.toContain("raw upstream error");
  });

  it.each([undefined, null, "", "provider_error", "unknown_kind"] as const)(
    "falls back to existing provider_error messaging when error_kind is %j",
    (errorKind) => {
      const serverFallback = formatErrorMessage("provider_error", "raw", false, errorKind);
      expect(serverFallback).toBe(formatErrorMessage("provider_error", "raw", false));
      expect(serverFallback).toContain("Dịch vụ AI máy chủ gặp sự cố");

      const byokFallback = formatErrorMessage("provider_error", "raw", true, errorKind);
      expect(byokFallback).toBe(formatErrorMessage("provider_error", "raw", true));
      expect(byokFallback).toContain("BYOK");
    },
  );

  it("ignores error_kind for non-provider error codes", () => {
    expect(formatErrorMessage("invalid_request", "raw", false, "rate_limit")).toBe(
      formatErrorMessage("invalid_request", "raw", false),
    );
  });
});
