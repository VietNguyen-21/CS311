import { expect, it } from "vitest";
import { buildBriefRequest, INITIAL_DEV_OPTIONS, parseCommaList } from "../src/lib/requestBuilder.ts";
import type { BriefDraft } from "../src/lib/requestBuilder.ts";

const draft: BriefDraft = {
  source: { tab: "paste", mode: "text", text: "  Nguồn kiểm chứng  ", articles: [] },
  interests: ["RAG"],
  excluded: [],
  description: "  ",
  contentKinds: [],
  languagesText: "",
  topK: 10,
  days: 7,
  outputLanguage: "en",
};

it.each([200_000, 200_001])("validates pasted text at %i characters", (length) => {
  const text = "a".repeat(length);
  const built = buildBriefRequest({
    ...draft,
    source: { tab: "paste", mode: "text", text: `  ${text}  `, articles: [] },
  });
  if (length === 200_000) {
    expect(built).toMatchObject({ request: { inputs: [{ origin_type: "paste", text }] } });
  } else {
    expect(built).toMatchObject({ error: /Văn bản vượt quá giới hạn/ });
  }
});

it.each([10, 11])("validates web input at %i URLs", (count) => {
  const urls = Array.from({ length: count }, (_, i) => `https://example.com/article${i}`);
  const built = buildBriefRequest({
    ...draft,
    source: { tab: "web", urlsText: urls.join("\r\n"), crawl: "fetch" },
  });
  if (count === 10) {
    expect(built).toMatchObject({ request: { inputs: [{ origin_type: "web", urls, crawl: "fetch" }] } });
  } else {
    expect(built).toEqual({ error: "Chỉ được nhập tối đa 10 URL mỗi lần chạy." });
  }
});

it("normalizes the request and omits disabled developer overrides", () => {
  const built = buildBriefRequest({
    ...draft,
    interests: parseCommaList(" RAG, RAG; An toàn "),
    contentKinds: ["abstract"],
    languagesText: " vi, en, vi ",
    devOptions: { ...INITIAL_DEV_OPTIONS, max_rounds: 0 },
  });
  expect(built).toEqual({
    request: {
      profile: { interests: ["RAG", "An toàn"], filters: { content_kinds: ["abstract"], languages: ["vi", "en"] } },
      inputs: [{ origin_type: "paste", text: "Nguồn kiểm chứng" }],
      options: { top_k: 10, days: 7, language: "en" },
    },
  });
});

it.each([
  ["max_rounds", 0, "1 đến 2"],
  ["max_rounds", 3, "1 đến 2"],
  ["candidate_k", 0, "1 đến 200"],
  ["candidate_k", 201, "1 đến 200"],
] as const)("rejects %s=%i at the first invalid DTO value", (name, value, range) => {
  const built = buildBriefRequest({
    ...draft,
    devOptions: { ...INITIAL_DEV_OPTIONS, enabled: true, [name]: value },
  });
  expect(built).toEqual({ error: `${name} phải là số nguyên từ ${range}.` });
});
