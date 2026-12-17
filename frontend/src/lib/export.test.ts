import { describe, expect, it } from "vitest";
import type { BriefResult } from "../api/types.ts";
import {
  buildExportJson,
  canExportBrief,
  getExportMarkdown,
  jsonFilename,
  markdownFilename,
  serializeExportJson,
} from "./export.ts";

function makeResult(verified: boolean): BriefResult {
  return {
    run_id: "run_abc123",
    created_at: "2026-12-16T08:00:00Z",
    status: "completed",
    verified,
    run_mode: "local",
    backend: "local",
    verification_backend: "local",
    profile: {
      id: "p_1",
      name: "My brief",
      interests: ["RAG"],
      excluded_topics: [],
      description: "",
      filters: { source_ids: [], content_kinds: [], languages: [] },
    },
    items: [
      {
        id: "item_1",
        title: "RAG Benchmark",
        article_ids: ["a_1"],
        url: "veribrief://paste/a_1",
        source: "Pasted text",
        published_at: "2026-12-16T07:00:00Z",
        content_kind: "full_text",
        rank_score: 0.9,
        ranking_reason: "Relevant",
        summary: "RAG improved faithfulness.",
        claims: [
          {
            id: "cl_1",
            text: "RAG improved faithfulness.",
            verdict: "supported",
            confidence: 0.95,
            reason: "Exact match",
            evidence: [
              {
                article_id: "a_1",
                sentence_id: 0,
                quote: "RAG improved faithfulness.",
                url: "veribrief://paste/a_1",
              },
            ],
            verifier: "local",
            published: true,
          },
          {
            id: "cl_2",
            text: "Unpublished draft claim.",
            verdict: "unclear",
            confidence: 0.2,
            reason: "No proof",
            evidence: [],
            verifier: "local",
            published: false,
          },
        ],
        contradicted_claims: [
          {
            id: "cl_3",
            text: "Latency dropped to zero.",
            verdict: "contradicted",
            confidence: 0.9,
            reason: "Contradicts sentence 1",
            evidence: [
              {
                article_id: "a_1",
                sentence_id: 1,
                quote: "Latency increased slightly by 12 ms.",
                url: "veribrief://paste/a_1",
              },
            ],
            verifier: "local",
            published: false,
          },
        ],
        match_tier: "in_profile",
        matched_keywords: ["RAG"],
        background: [],
        what_changed: "",
        translation: "",
        status: "verified",
      },
    ],
    sources: [
      {
        article_id: "a_1",
        title: "RAG Benchmark",
        url: "veribrief://paste/a_1",
        source: "Pasted text",
        origin_type: "paste",
        published_at: "2026-12-16T07:00:00Z",
        content_kind: "full_text",
        source_sentences: [
          { sentence_id: 0, text: "RAG improved faithfulness." },
          { sentence_id: 1, text: "Latency increased slightly by 12 ms." },
        ],
        source_expired: false,
      },
    ],
    warnings: [],
    metrics: {},
    trace: [
      {
        stage: "finalize",
        status: "ok",
        message: "Done",
        duration_ms: 12,
        timestamp: "2026-12-16T08:00:01Z",
      },
    ],
    export_markdown: "# VeriBrief\n\n- RAG improved faithfulness.",
  };
}

describe("export helpers", () => {
  it("strips trace, clears contradicted_claims, and keeps only published claims in JSON export", () => {
    const result = makeResult(true);
    const exported = buildExportJson(result);

    expect("trace" in exported).toBe(false);
    expect(exported.items[0].claims.map((c) => c.id)).toEqual(["cl_1"]);
    expect(exported.items[0].contradicted_claims).toEqual([]);
    expect(getExportMarkdown(result)).toBe(result.export_markdown);
    expect(markdownFilename(result.run_id)).toBe("veribrief-run_abc123.md");
    expect(jsonFilename(result.run_id)).toBe("veribrief-run_abc123.json");
  });

  it("blocks export when verified is false", () => {
    const unverified = makeResult(false);
    expect(canExportBrief(unverified)).toBe(false);
    expect(() => serializeExportJson(unverified)).toThrow("export_unverified");
    expect(() => getExportMarkdown(unverified)).toThrow("export_unverified");
  });
});
