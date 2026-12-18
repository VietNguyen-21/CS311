import { expect, it } from "vitest";
import {
  buildBriefRequest,
  DEFAULT_TOP_K,
  INITIAL_DEV_OPTIONS,
  parseCommaList,
} from "../src/lib/requestBuilder.ts";
import type { BriefDraft } from "../src/lib/requestBuilder.ts";

const draft: BriefDraft = {
  source: { tab: "paste", mode: "text", text: "  Nguồn kiểm chứng  ", articles: [] },
  interests: ["RAG"],
  excluded: [],
  description: "  ",
  contentKinds: [],
  languagesText: "",
  topK: DEFAULT_TOP_K,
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

it("sends web.respect_robots: false only when explicitly disabled for URL inputs", () => {
  const defaultBuilt = buildBriefRequest({
    ...draft,
    source: { tab: "web", urlsText: "https://example.com/post", crawl: "fetch" },
  });
  expect("request" in defaultBuilt).toBe(true);
  if ("request" in defaultBuilt) {
    expect(defaultBuilt.request.inputs?.[0]).toEqual({
      origin_type: "web",
      urls: ["https://example.com/post"],
      crawl: "fetch",
    });
    expect(defaultBuilt.request.inputs?.[0]).not.toHaveProperty("respect_robots");
  }

  const ignoreRobotsBuilt = buildBriefRequest({
    ...draft,
    source: { tab: "web", urlsText: "https://example.com/post", crawl: "fetch", respectRobots: false },
  });
  expect(ignoreRobotsBuilt).toMatchObject({
    request: {
      inputs: [
        {
          origin_type: "web",
          urls: ["https://example.com/post"],
          crawl: "fetch",
          respect_robots: false,
        },
      ],
    },
  });

  const followedBuilt = buildBriefRequest({
    ...draft,
    source: {
      tab: "sources",
      sources: [{ kind: "rss", locator: "https://blog.python.org/rss.xml", name: "Python Insider" }],
    },
  });
  expect("request" in followedBuilt).toBe(true);
  if ("request" in followedBuilt) {
    expect(followedBuilt.request.inputs?.[0]).not.toHaveProperty("respect_robots");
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
      options: { top_k: 5, days: 7, language: "en" },
    },
  });
});

it("defaults to top_k=5 and single-agent, single-round Dev Studio options", () => {
  expect(DEFAULT_TOP_K).toBe(5);
  expect(INITIAL_DEV_OPTIONS).toMatchObject({
    enabled: false,
    multi_agent: false,
    max_rounds: 1,
  });

  const devBuilt = buildBriefRequest({
    ...draft,
    devOptions: { ...INITIAL_DEV_OPTIONS, enabled: true },
  });
  expect(devBuilt).toMatchObject({
    request: {
      options: {
        top_k: 5,
        multi_agent: false,
        max_rounds: 1,
      },
    },
  });

  const overridden = buildBriefRequest({
    ...draft,
    topK: 20,
    devOptions: { ...INITIAL_DEV_OPTIONS, enabled: true, multi_agent: true, max_rounds: 2 },
  });
  expect(overridden).toMatchObject({
    request: {
      options: {
        top_k: 20,
        multi_agent: true,
        max_rounds: 2,
      },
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

it.each([["Asia/Saigon", -420], ["UTC", 0]] as const)(
  "sends the entered as_of clock time as UTC in %s (FE-31)",
  (zone, offset) => {
    const previous = process.env.TZ;
    process.env.TZ = zone;
    try {
      const as_of = "2026-12-10T10:00";
      expect(new Date(as_of).getTimezoneOffset()).toBe(offset);
      expect(buildBriefRequest({
        ...draft,
        devOptions: { ...INITIAL_DEV_OPTIONS, enabled: true, as_of },
      })).toMatchObject({ request: { options: { as_of: "2026-12-10T10:00:00.000Z" } } });
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  },
);
