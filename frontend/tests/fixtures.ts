import type {
  BriefResult,
  BriefStreamFrame,
  ClaimView,
  ContentKind,
  CorpusStats,
  DigestItemView,
  DiscoverCard,
  DiscoverResponse,
  DiscoverTopic,
  ErrorEnvelope,
  FrameMeta,
  Health,
  HealthLlm,
  NodeName,
  RetrieveHit,
  RetrieveResponse,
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

export const configuredStudioLlm: HealthLlm = {
  default_provider: "gemini",
  default_model: "gemini-3.5-flash-lite",
  configured_providers: ["gemini", "openai"],
};

export function health(
  devMode: boolean,
  llm: HealthLlm = devMode
    ? { default_provider: "local", default_model: null, configured_providers: [] }
    : { server_ai: true },
): Health {
  return {
    status: "ok",
    version: "0.1.0",
    dev_mode: devMode,
    modes: { local: true, byok: true, llm_crawl: "byok_only" },
    storage: { backend: "memory", status: "not_configured" },
    db_configured: false,
    llm,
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

export function makeManySourcesResult(count = 20): BriefResult {
  const base = makeResult();
  const sources: SourceView[] = [];
  const items: DigestItemView[] = [];
  for (let idx = 1; idx <= count; idx += 1) {
    const id = `a_${String(idx).padStart(16, "0")}`;
    const title = `Báo cáo kỹ thuật chuyên sâu số ${idx} về kiểm chứng bằng chứng câu nguồn và đánh giá độ trung thực RAG quy mô lớn`;
    const sentences = idx === 18
      ? Array.from({ length: 48 }, (_, sIdx) =>
          `Câu đối chiếu số ${sIdx + 1} của bài nguồn ${idx} mô tả kết quả đo lường RAG chi tiết.`,
        )
      : [
          `Câu mở đầu của bài nguồn số ${idx} về RAG và kiểm chứng nguồn.`,
          `Câu chi tiết thứ hai của bài nguồn số ${idx} ghi nhận độ chính xác ổn định.`,
        ];
    const source = makeSource(id, `veribrief://paste/${id}`, title, sentences);
    const targetSentence = idx === 18 ? 43 : 0;
    const claim = makeClaim(`cl_many_${idx}`, source, targetSentence);
    sources.push(source);
    items.push(makeItem(source, claim, "in_profile"));
  }
  const featuredIdx = Math.min(17, items.length - 1);
  return {
    ...base,
    run_id: `run_p5_${count}_sources`,
    items,
    sources,
    warnings: [],
    export_markdown: `# Bản tin ${count} nguồn\n\n- ${items[featuredIdx].summary} [${sources[featuredIdx].article_id} · ${featuredIdx === 17 ? 43 : 0}]\n`,
  };
}

export const LONG_UNBROKEN_TOKEN = "VeriBriefUnbrokenToken".repeat(6).slice(0, 120);

export function makeLongTokenResult(): BriefResult {
  const base = makeResult();
  const token = LONG_UNBROKEN_TOKEN;
  const source = makeSource(
    "a_longtoken",
    "veribrief://paste/a_longtoken",
    token,
    [
      `Mở đầu với mã định danh dài ${token} để kiểm tra ngắt dòng.`,
      `Bằng chứng mâu thuẫn chứa ${token} không có dấu cách.`,
    ],
  );
  const supported = makeClaim("cl_long_ok", source, 0);
  const contradicted = makeClaim("cl_long_contra", source, 1, `Nhận định mâu thuẫn ${token}`);
  const item = makeItem(source, supported, "in_profile");
  item.matched_keywords = [token];
  item.contradicted_claims = [contradicted];
  return {
    ...base,
    run_id: "run_p5_long_token",
    items: [item],
    sources: [source],
    warnings: [],
    export_markdown: `# ${token}\n\n- ${supported.text}\n`,
  };
}

export function sseForResult(result: BriefResult, extraWarnings: FixtureFrame[] = []): string {
  const progress: FixtureFrame[] = nodes.flatMap((node): FixtureFrame[] => [
    ["node_started", { node, round: null }],
    ["node_finished", { node, round: null, status: "ok", duration_ms: 15, message: "Done" }],
  ]);
  return encodeFrames([
    ["run_started", {
      run_mode: result.run_mode,
      backend: result.backend,
      verification_backend: result.verification_backend,
      input_articles: result.sources.length,
      nodes,
    }],
    ...extraWarnings,
    ...progress,
    ["result", result],
    ["done", { status: "completed", duration_ms: 250 }],
  ], result.run_id);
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

export function encodeFrames(frames: FixtureFrame[], id = runId): string {
  return ": ping\n\n" + frames.map(([event, data], seq) =>
    `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify({ ...data, run_id: id, seq, ts: timestamp })}\n\n`,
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

export const sampleCorpusStats: CorpusStats = {
  storage_backend: "supabase",
  generated_at: "2026-12-18T08:00:00Z",
  sources: [
    {
      source_id: "srv-src-hf-0001",
      name: "Hugging Face Blog",
      kind: "rss",
      locator: "https://huggingface.co/blog/feed.xml",
      article_count: 14,
      live_count: 12,
      oldest_published_at: "2026-12-01T08:00:00Z",
      latest_published_at: "2026-12-18T06:00:00Z",
      expires_at_min: "2026-12-20T08:00:00Z",
      expires_at_max: "2027-01-17T08:00:00Z",
      status: "healthy",
    },
    {
      source_id: "srv-src-arxiv-0002",
      name: "arXiv cs.CL",
      kind: "arxiv",
      locator: "cs.CL",
      article_count: 22,
      live_count: 20,
      oldest_published_at: "2026-12-01T08:00:00Z",
      latest_published_at: "2026-12-18T05:00:00Z",
      expires_at_min: "2026-12-20T08:00:00Z",
      expires_at_max: "2027-01-17T08:00:00Z",
      status: "healthy",
    },
  ],
};

export function makeDiscoverCards(topic: DiscoverTopic = "for_you") {
  const isAll = topic === "all";
  const cards = [
    {
      article_id: "a_disc_1",
      title: "Đánh giá độ trung thực trích dẫn trong hệ thống RAG tiếng Việt",
      url: "https://example.com/rag-faithfulness",
      source: "Hugging Face Blog",
      source_kind: "rss",
      origin_type: "web",
      published_at: "2026-12-18T06:00:00Z",
      excerpt: "Thử nghiệm đối chiếu từng câu nguồn giúp chặn nhận định mâu thuẫn trên tập đánh giá RAG đa ngôn ngữ.",
      language: "vi",
      content_kind: "full_text",
      score: isAll ? null : 1,
      match_tier: isAll ? null : "in_profile",
      matched_keywords: isAll ? [] : ["RAG", "trích dẫn"],
      matched_clusters: isAll ? [] : ["rag"],
    },
    {
      article_id: "a_disc_2",
      title: "Benchmarking BM25 + LSA hybrid retrieval under strict latency budgets",
      url: "https://arxiv.org/abs/2612.00001",
      source: "arXiv cs.CL",
      source_kind: "arxiv",
      origin_type: "web",
      published_at: "2026-12-18T04:00:00Z",
      excerpt: "Combining lexical BM25 with latent semantic indexing achieves sub-50ms retrieval over technical corpora.",
      language: "en",
      content_kind: "abstract",
      score: isAll ? null : topic === "arxiv" ? 1 : 0.89,
      match_tier: isAll ? null : "in_profile",
      matched_keywords: isAll ? [] : ["BM25", "LSA"],
      matched_clusters: isAll ? [] : ["rag"],
    },
    {
      article_id: "a_disc_3",
      title: "Phòng thủ SSRF trên tầng biên toàn cầu với DNS pinning",
      url: "https://blog.cloudflare.com/ssrf-defense",
      source: "Cloudflare Engineering",
      source_kind: "rss",
      origin_type: "web",
      published_at: "2026-12-17T22:00:00Z",
      excerpt: "Phân tích kỹ thuật kiểm tra dải IP công khai ở mọi bước chuyển hướng HTTP để ngăn chặn rò rỉ mạng nội bộ.",
      language: "vi",
      content_kind: "full_text",
      score: isAll ? null : 0.82,
      match_tier: isAll ? null : "in_profile",
      matched_keywords: isAll ? [] : ["SSRF"],
      matched_clusters: isAll ? [] : ["cybersecurity"],
    },
    {
      article_id: "a_disc_4",
      title: "LangGraph v0.4 release notes: streaming SSE checkpoints",
      url: "https://github.com/langchain-ai/langgraph/releases/tag/v0.4",
      source: "LangGraph Releases",
      source_kind: "github",
      origin_type: "web",
      published_at: "2026-12-17T14:00:00Z",
      excerpt: "Release highlights include deterministic node streaming frames and graceful cancellation support.",
      language: "en",
      content_kind: "release_notes",
      score: isAll ? null : 0.74,
      match_tier: isAll ? null : "filter_fill",
      matched_keywords: [],
      matched_clusters: [],
    },
  ] satisfies (DiscoverCard & { content_kind: ContentKind })[];
  return topic === "arxiv" ? cards.filter((card) => card.source_kind === "arxiv") : cards;
}

export function makeDiscoverResponse(
  topic: DiscoverTopic = "for_you",
  items: DiscoverCard[] = makeDiscoverCards(topic),
): DiscoverResponse {
  return {
    generated_at: "2026-12-18T08:00:00Z",
    topic,
    total: items.length,
    items,
  };
}

export function makeRetrieveResponse(query = "đánh giá RAG"): RetrieveResponse {
  const ranks = [
    {
      reason: "Trực tiếp phân tích phương pháp đánh giá độ trung thực trích dẫn trong RAG.",
      local_score: 0.88,
      rerank_score: 0.94,
    },
    {
      reason: "Đo lường truy xuất lai BM25 + LSA với ngân sách độ trễ nghiêm ngặt.",
      local_score: 0.81,
      rerank_score: 0.87,
    },
  ];
  const hits: RetrieveHit[] = makeDiscoverCards().slice(0, ranks.length).map((card, index) => ({
    ...card,
    ...ranks[index],
    score: ranks[index].rerank_score,
  }));
  return {
    query,
    run_mode: "byok",
    reranked: true,
    candidates_considered: hits.length,
    items: hits,
  };
}

export function makeSelectedArticlesResult(articleIds: readonly string[]): BriefResult {
  const cards = makeDiscoverCards().filter((card) => articleIds.includes(card.article_id));
  const sources = cards.map((card) => ({
    ...makeSource(card.article_id, card.url, card.title, [card.excerpt]),
    source: card.source,
    published_at: card.published_at,
    content_kind: card.content_kind,
  }));
  const items = sources.map((source, index) => ({
    ...makeItem(source, makeClaim(`cl_${source.article_id}`, source, 0), cards[index].match_tier ?? "filter_fill"),
    published_at: source.published_at,
    content_kind: source.content_kind,
  }));
  return {
    ...makeResult(),
    items,
    sources,
    warnings: [],
    export_markdown: items.map((item) => `- ${item.summary} [${item.article_ids[0]} · 0]`).join("\n"),
  };
}
