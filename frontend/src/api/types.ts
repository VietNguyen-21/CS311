export type OriginType = "paste" | "upload" | "web";

export type RunMode = "local" | "byok";

export type ServerLlmProvider = "gemini" | "groq" | "openai" | "local";

export type ContentKind =
  | "full_text"
  | "abstract"
  | "feed_summary"
  | "release_notes"
  | "demo";

export type FilterContentKind = Exclude<ContentKind, "demo">;

export type Verdict = "supported" | "contradicted" | "not_mentioned" | "unclear";

export type CrawlMode = "fetch" | "llm";

export type OutputLanguage = "en" | "vi";

export type MatchTier = "in_profile" | "filter_fill";

export type NodeName =
  | "ingest"
  | "load"
  | "retrieve"
  | "deduplicate"
  | "rank"
  | "history"
  | "writer"
  | "claim_extractor"
  | "verifier"
  | "editor"
  | "finalize";

export type ErrorCode =
  | "invalid_request"
  | "no_articles"
  | "invalid_encoding"
  | "unsupported_media_type"
  | "payload_too_large"
  | "byok_required"
  | "invalid_llm_endpoint"
  | "option_not_allowed"
  | "option_unavailable"
  | "unauthorized"
  | "invalid_token"
  | "not_found"
  | "export_unverified"
  | "cron_unavailable"
  | "storage_unavailable"
  | "internal_error"
  | "provider_error"
  | "pipeline_error"
  | "timeout"
  | "cancelled";

export type ProviderErrorKind =
  | "rate_limit"
  | "timeout"
  | "schema_error"
  | "http_error"
  | "budget"
  | "provider_error";

export type KnownWarningCode =
  | "content_too_short"
  | "future_dated"
  | "fetch_blocked"
  | "robots_disallowed"
  | "fetch_failed"
  | "feed_rejected"
  | "corpus_miss"
  | "llm_crawl_unverifiable"
  | "translation_requires_byok"
  | "warning";

export interface ProfileFilters {
  source_ids: string[];
  content_kinds: FilterContentKind[];
  languages: string[];
}

export interface ProfileFiltersInput {
  source_ids?: string[];
  content_kinds?: FilterContentKind[];
  languages?: string[];
}

export interface Profile {
  id: string;
  name: string;
  interests: string[];
  excluded_topics: string[];
  description: string;
  filters: ProfileFilters;
}

export interface ProfileInput {
  id?: string | null;
  name?: string;
  interests: string[];
  excluded_topics?: string[];
  description?: string;
  filters?: ProfileFiltersInput;
}

export interface PastedArticle {
  title?: string | null;
  content: string;
  published_at?: string | null;
}

export type PasteInput =
  | {
      origin_type: "paste";
      text: string;
      articles?: null;
    }
  | {
      origin_type: "paste";
      articles: PastedArticle[];
      text?: null;
    };

export interface UploadInput {
  origin_type: "upload";
  file_field: string;
}

export type SourceKind = "rss" | "arxiv" | "github" | "web";

export interface WebSourceInput {
  kind: SourceKind;
  locator: string;
  name?: string;
}

export type WebInput =
  | {
      origin_type: "web";
      urls: string[];
      sources?: never;
      crawl?: CrawlMode;
      respect_robots?: boolean;
    }
  | {
      origin_type: "web";
      sources: WebSourceInput[];
      urls?: never;
      crawl?: "fetch";
    };

export type BriefInput = PasteInput | UploadInput | WebInput;

export interface BriefOptions {
  top_k?: number;
  days?: number;
  language?: OutputLanguage;
  provider?: ServerLlmProvider;
  model?: string;
  backend?: "auto" | "local" | "llm" | "cross_encoder" | "jev";
  embedding?: "lsa" | "sentence_transformer";
  deduplicate?: boolean;
  history?: boolean;
  verify?: boolean;
  routing?: boolean;
  multi_agent?: boolean;
  max_rounds?: number;
  candidate_k?: number;
  as_of?: string | null;
  dataset?: "demo" | "live";
}

export interface BriefRequest {
  workspace?: "user" | "dev";
  profile: ProfileInput;
  inputs?: BriefInput[];
  article_ids?: string[];
  options?: BriefOptions;
}

export interface Evidence {
  article_id: string;
  sentence_id: number;
  quote: string;
  url: string;
}

export interface ClaimView {
  id: string;
  text: string;
  verdict: Verdict;
  confidence: number;
  reason: string;
  evidence: Evidence[];
  verifier: string;
  published: boolean;
}

export interface DigestItemView {
  id: string;
  title: string;
  article_ids: string[];
  url: string;
  source: string;
  published_at: string;
  content_kind: string;
  rank_score: number;
  ranking_reason: string;
  summary: string;
  claims: ClaimView[];
  contradicted_claims: ClaimView[];
  match_tier: MatchTier;
  matched_keywords: string[];
  matched_clusters?: string[];
  background: Record<string, unknown>[];
  what_changed: string;
  translation: string;
  status: string;
}

export interface SourceSentence {
  sentence_id: number;
  text: string;
}

export interface SourceView {
  article_id: string;
  title: string | null;
  url: string;
  source: string | null;
  origin_type: OriginType | null;
  published_at: string | null;
  content_kind: ContentKind | null;
  source_sentences: SourceSentence[];
  source_expired: boolean;
}

export interface Trace {
  stage: string;
  status: string;
  message: string;
  duration_ms: number;
  timestamp: string;
  code?: ErrorCode | (string & {}) | null;
  error_kind?: ProviderErrorKind | (string & {}) | null;
}

export interface BriefResult {
  workspace?: "user" | "dev" | null;
  run_id: string;
  created_at: string;
  status: "completed";
  verified: boolean;
  run_mode: RunMode;
  backend: string;
  verification_backend: string;
  profile: Profile;
  items: DigestItemView[];
  sources: SourceView[];
  warnings: string[];
  metrics: Record<string, unknown>;
  trace: Trace[];
  export_markdown: string;
}

export interface ErrorDetail {
  code: ErrorCode | (string & {});
  message: string;
  stage?: string | null;
  error_kind?: ProviderErrorKind | (string & {}) | null;
}

export interface ErrorEnvelope {
  error: ErrorDetail;
}

export interface HealthModes {
  local: boolean;
  byok: boolean;
  llm_crawl: "byok_only" | (string & {});
}

export interface HealthStorage {
  backend: "memory" | "sqlite" | "supabase";
  status: "ok" | "unavailable" | "not_configured";
}

export interface HealthLlm {
  server_ai?: boolean;
  default_provider?: string;
  default_model?: string | null;
  configured_providers?: string[];
}

export interface HealthAuth {
  enabled: boolean;
}

export interface Health {
  status: "ok" | "degraded";
  version: string;
  dev_mode: boolean;
  modes: HealthModes;
  storage: HealthStorage;
  db_configured: boolean;
  llm?: HealthLlm;
  auth?: HealthAuth;
}

export interface FrameMeta {
  run_id: string;
  seq: number;
  ts: string;
}

export interface RunStartedPayload extends FrameMeta {
  run_mode: RunMode;
  backend: string;
  verification_backend: string;
  input_articles: number;
  nodes: NodeName[];
}

export interface NodeStartedPayload extends FrameMeta {
  node: NodeName;
  round: number | null;
}

export interface NodeFinishedPayload extends FrameMeta {
  node: NodeName;
  round: number | null;
  status: "ok" | "failed";
  duration_ms: number;
  message: string;
  code?: ErrorCode | (string & {}) | null;
  error_kind?: ProviderErrorKind | (string & {}) | null;
}

export interface WarningPayload extends FrameMeta {
  code: KnownWarningCode | (string & {});
  message: string;
  stage: string | null;
}

export interface ResultPayload extends BriefResult, FrameMeta {}

export interface ErrorPayload extends FrameMeta, ErrorEnvelope {}

export interface DonePayload extends FrameMeta {
  status: "completed" | "failed" | "cancelled";
  duration_ms: number;
}

export type BriefStreamFrame =
  | { id: string | null; event: "run_started"; data: RunStartedPayload }
  | { id: string | null; event: "node_started"; data: NodeStartedPayload }
  | { id: string | null; event: "node_finished"; data: NodeFinishedPayload }
  | { id: string | null; event: "warning"; data: WarningPayload }
  | { id: string | null; event: "result"; data: ResultPayload }
  | { id: string | null; event: "error"; data: ErrorPayload }
  | { id: string | null; event: "done"; data: DonePayload };

export interface ByokConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

export type ByokProbeFailureReason =
  | "auth_failed"
  | "not_found"
  | "unreachable"
  | "timeout"
  | "bad_response";

export type ByokProbeResult =
  | {
      ok: true;
      provider_host: string;
      model: string;
      model_listed: boolean | null;
      latency_ms: number;
    }
  | {
      ok: false;
      reason: ByokProbeFailureReason | (string & {});
      latency_ms: number;
    };

export type AnnotationLabel = "correct" | "incorrect" | "unsure";

export interface AnnotationInput {
  run_id: string;
  claim_id: string;
  label: AnnotationLabel;
  note?: string;
}

export interface AnnotationFeedback {
  id: string;
  run_id: string;
  claim_id: string;
  label: AnnotationLabel;
  note: string | null;
  created_at: string;
}

export interface AnnotationCreated {
  id: string;
}

export interface PersonalSource {
  id: string;
  kind: SourceKind;
  locator: string;
  retention_hours: number | null;
  name: string;
  enabled: boolean;
  shared: boolean;
}

export interface PersonalSourceInput {
  kind: SourceKind;
  locator: string;
  retention_hours?: number | null;
  name?: string;
  enabled?: boolean;
}

export interface RunSummary {
  run_id: string;
  created_at: string;
  status: "running" | "completed" | "failed" | "cancelled" | (string & {});
  supported_count: number;
  contradicted_count: number;
}

export interface RunPage {
  items: RunSummary[];
  next_cursor: string | null;
}

export type PersonalRunDetail = BriefResult | RunSummary;

export type AdlcGroupBy = "prompt_version" | "pipeline_version";

export interface AdlcFeedbackRatios {
  correct: number;
  incorrect: number;
  unsure: number;
}

export interface AdlcMetricPoint {
  version: string;
  runs: number;
  supported: number;
  contradicted: number;
  supported_ratio: number;
  contradicted_ratio: number;
  avg_latency_ms: number | null;
  p95_latency_ms: number | null;
  feedback_ratios: AdlcFeedbackRatios;
}

export interface AdlcMetricsResponse {
  series: AdlcMetricPoint[];
}

export type StorageBackend = "memory" | "sqlite" | "supabase";

export type KeyStatus = "configured" | "missing";

export type CoverageStatus = "empty" | "stale" | "healthy";

export interface SourceCoverage {
  source_id: string;
  name: string;
  kind: SourceKind;
  locator: string;
  article_count: number;
  live_count: number;
  oldest_published_at: string | null;
  latest_published_at: string | null;
  expires_at_min: string | null;
  expires_at_max: string | null;
  status: CoverageStatus;
}

export interface CorpusStats {
  storage_backend: StorageBackend;
  generated_at: string;
  sources: SourceCoverage[];
}

export interface TableCounts {
  articles: number;
  sources: number;
  runs: number;
  crawl_cache: number;
  feedback: number;
  profiles: number;
}

export interface ServerKeysStatus {
  gemini: KeyStatus;
  groq: KeyStatus;
  openai: KeyStatus;
  cron_secret: KeyStatus;
  service_role: KeyStatus;
}

export interface StorageDeployment {
  storage_backend: StorageBackend;
  db_configured: boolean;
  supabase_host: string | null;
  pooler_port: number | null;
  transaction_pooler: boolean;
  auth_enabled: boolean;
  public_supabase_url: string | null;
  server_keys_status: ServerKeysStatus;
}

export interface StorageStatus {
  coverage: CorpusStats | null;
  tables: TableCounts | null;
  deployment: StorageDeployment;
  storage_status?: "unavailable" | null;
}

export interface CorpusRefreshError {
  source_id: string;
  code: string;
}

export interface CorpusRefreshResult {
  fetched: number;
  inserted: number;
  updated: number;
  purged: number;
  errors: CorpusRefreshError[];
  errors_count: number;
  duration_ms: number;
  partial?: boolean | null;
}

export type DiscoverTopic =
  | "for_you"
  | "all"
  | "ai_llm"
  | "systems"
  | "security"
  | "open_source"
  | "arxiv";

export interface DiscoverCard {
  article_id: string;
  title: string;
  url: string;
  source: string;
  source_kind: SourceKind | null;
  origin_type: OriginType;
  published_at: string;
  excerpt: string;
  language: string | null;
  content_kind: ContentKind | (string & {});
  score: number | null;
  match_tier: MatchTier | null;
  matched_keywords: string[];
  matched_clusters: string[];
}

export interface DiscoverResponse {
  generated_at: string;
  topic: DiscoverTopic | (string & {});
  total: number;
  items: DiscoverCard[];
}

export interface DiscoverParams {
  topic?: DiscoverTopic;
  days?: number;
  limit?: number;
  interests?: readonly string[];
  excludes?: readonly string[];
  sourceIds?: readonly string[];
  languages?: readonly string[];
  contentKinds?: readonly FilterContentKind[];
}

export interface RetrieveOptions {
  days?: number;
  limit?: number;
}

export interface RetrieveRequest {
  query: string;
  profile?: ProfileInput;
  topic?: DiscoverTopic;
  options?: RetrieveOptions;
}

export interface RetrieveHit extends DiscoverCard {
  reason: string;
  local_score: number;
  rerank_score: number | null;
}

export interface RetrieveResponse {
  query: string;
  run_mode: RunMode;
  reranked: boolean;
  candidates_considered: number;
  items: RetrieveHit[];
}
