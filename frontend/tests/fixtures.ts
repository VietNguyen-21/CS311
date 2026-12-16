import type {
  BriefResult,
  BriefStreamFrame,
  ClaimView,
  DigestItemView,
  ErrorEnvelope,
  FrameMeta,
  Health,
  NodeName,
  SourceView,
} from "../src/api/types.ts";

const timestamp = "2026-12-16T08:00:00Z";
const runId = "run_p5_fixture";
const nodes: NodeName[] = [
  "ingest", "load", "retrieve", "deduplicate", "rank", "history",
  "writer", "claim_extractor", "verifier", "editor", "finalize",
];

export const pasteText =
  "A new RAG evaluation measures citation accuracy. The RAG benchmark compares citations against source sentences.";

export function health(devMode: boolean): Health {
  return {
    status: "ok",
    version: "0.1.0",
    dev_mode: devMode,
    modes: { local: true, byok: true, llm_crawl: "byok_only" },
    storage: { backend: "memory", status: "not_configured" },
    db_configured: false,
  };
}

function makeSource(id: string, url: string, title: string, sentences: string[]): SourceView {
  const isWeb = url.startsWith("https:");
  return {
    article_id: id,
    title,
    url,
    source: isWeb ? "example.com" : "Pasted text",
    origin_type: isWeb ? "web" : "paste",
    published_at: timestamp,
    content_kind: "full_text",
    source_sentences: sentences.map((text, sentence_id) => ({ sentence_id, text })),
    source_expired: false,
  };
}

function makeClaim(
  id: string, source: SourceView, sentenceId: number, contradictedText?: string,
): ClaimView {
  const quote = source.source_sentences[sentenceId].text;
  return {
    id,
    text: contradictedText ?? quote,
    verdict: contradictedText ? "contradicted" : "supported",
    confidence: 0.95,
    reason: "Source comparison",
    evidence: [{ article_id: source.article_id, sentence_id: sentenceId, quote, url: source.url }],
    verifier: "local",
    published: !contradictedText,
  };
}

function makeItem(
  source: SourceView, claim: ClaimView, matchTier: DigestItemView["match_tier"],
): DigestItemView {
  return {
    id: `item_${source.article_id}`,
    title: source.title ?? "",
    article_ids: [source.article_id],
    url: source.url,
    source: source.source ?? "",
    published_at: timestamp,
    content_kind: "full_text",
    rank_score: 0.9,
    ranking_reason: "Relevance",
    summary: claim.text,
    claims: [claim],
    contradicted_claims: [],
    match_tier: matchTier,
    matched_keywords: matchTier === "in_profile" ? ["RAG"] : [],
    background: [],
    what_changed: "",
    translation: "",
    status: "verified",
  };
}

export function makeResult(): BriefResult {
  const sentences = Array.from({ length: 48 }, (_, index) =>
    `Quan sát số ${index + 1} mô tả cách đối chiếu bằng chứng trong bộ đánh giá RAG.`,
  );
  const paste = makeSource("a_paste", "veribrief://paste/a_paste", "Đánh giá RAG", sentences);
  const web = makeSource("a_web", "https://example.com/benchmark", "Báo cáo hiệu năng", [
    "Báo cáo đã kiểm tra ba phiên bản.",
    "Độ trễ tăng thêm 12 mili giây.",
  ]);
  const supported = makeClaim("cl_supported", paste, 43);
  const webItem = makeItem(web, makeClaim("cl_web", web, 0), "filter_fill");
  webItem.contradicted_claims = [makeClaim("cl_contradicted", web, 1, "Độ trễ giảm về 0.")];
  return {
    run_id: runId,
    created_at: timestamp,
    status: "completed",
    verified: true,
    run_mode: "local",
    backend: "local",
    verification_backend: "local",
    profile: {
      id: "p_fixture", name: "P5", interests: ["RAG"], excluded_topics: [], description: "",
      filters: { source_ids: [], content_kinds: [], languages: [] },
    },
    items: [makeItem(paste, supported, "in_profile"), webItem],
    sources: [paste, web],
    warnings: ["content_too_short"],
    metrics: {},
    trace: [{ stage: "finalize", status: "ok", message: "Done", duration_ms: 33, timestamp }],
    export_markdown: `# Bản tin đã kiểm chứng\n\n- ${supported.text} [a_paste · 43]\n- ${webItem.summary} [a_web · 0]\n`,
  };
}

export const byokError: ErrorEnvelope = {
  error: { code: "byok_required", message: "LLM Crawl needs an API key.", stage: "ingest" },
};

export const pipelineError: ErrorEnvelope = {
  error: { code: "pipeline_error", message: "Pipeline failed.", stage: "verifier" },
};

type FixtureFrame = {
  [Event in BriefStreamFrame["event"]]: [
    event: Event,
    data: Omit<Extract<BriefStreamFrame, { event: Event }>["data"], keyof FrameMeta>,
  ];
}[BriefStreamFrame["event"]];

function encodeFrames(frames: FixtureFrame[]): string {
  return ": ping\n\n" + frames.map(([event, data], seq) =>
    `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify({ ...data, run_id: runId, seq, ts: timestamp })}\n\n`,
  ).join("");
}

const started: FixtureFrame = ["run_started", {
  run_mode: "local", backend: "local", verification_backend: "local", input_articles: 2, nodes,
}];

export function successfulSse(): string {
  const progress: FixtureFrame[] = nodes.flatMap((node): FixtureFrame[] => {
    const round = node === "verifier" ? 0 : node === "editor" ? 1 : null;
    const pass = (stepRound: number | null): FixtureFrame[] => [
      ["node_started", { node, round: stepRound }],
      ["node_finished", { node, round: stepRound, status: "ok", duration_ms: 33, message: "Done" }],
    ];
    return node === "editor"
      ? [...pass(round), ["node_started", { node: "verifier", round: 1 }],
        ["node_finished", { node: "verifier", round: 1, status: "ok", duration_ms: 41, message: "Done" }]]
      : pass(round);
  });
  return encodeFrames([
    started,
    ["warning", { code: "content_too_short", message: "One item was dropped.", stage: "ingest" }],
    ...progress,
    ["result", makeResult()],
    ["done", { status: "completed", duration_ms: 500 }],
  ]);
}

export function failedSse(): string {
  return encodeFrames([
    started,
    ["node_started", { node: "verifier", round: 0 }],
    ["error", pipelineError],
    ["done", { status: "failed", duration_ms: 50 }],
  ]);
}

export function runningSse(): string {
  return encodeFrames([started, ["node_started", { node: "verifier", round: 0 }]]);
}
