import type {
  BriefRequest,
  CorpusStats,
  DiscoverTopic,
  OutputLanguage,
  ProfileFiltersInput,
  ProfileInput,
  SourceKind,
} from "../api/types.ts";
import type { FollowedSource, UserProfile } from "./presets.ts";

export const MAX_SELECTED_ARTICLES = 10;

export const DISCOVER_DEFAULT_INTERESTS: readonly string[] = [
  "llm",
  "rag",
  "ai agent",
  "open source",
  "cybersecurity",
];

export interface TopicPillMeta {
  id: DiscoverTopic;
  label: string;
  testId: string;
}

export const DISCOVER_TOPIC_PILLS: readonly TopicPillMeta[] = [
  { id: "for_you", label: "Dành cho bạn", testId: "topic-pill-for_you" },
  { id: "all", label: "Tất cả", testId: "topic-pill-all" },
  { id: "ai_llm", label: "AI & LLM", testId: "topic-pill-ai_llm" },
  { id: "systems", label: "Hệ thống", testId: "topic-pill-systems" },
  { id: "security", label: "Bảo mật", testId: "topic-pill-security" },
  { id: "open_source", label: "Mã nguồn mở", testId: "topic-pill-open_source" },
  { id: "arxiv", label: "arXiv", testId: "topic-pill-arxiv" },
];

export type ArticleLanguageFilter = "" | "vi" | "en";

export interface ServerSourceOption {
  sourceId: string;
  name: string;
  kind: SourceKind;
  locator: string;
  liveCount: number | null;
  personal: boolean;
}

function sourceTupleKey(kind: string, locator: string): string {
  return `${kind}\n${locator.trim().toLowerCase()}`;
}

/**
 * Builds the followable source list for PersonalizationDrawer using ONLY real server IDs
 * from GET /api/corpus/stats (shared sources) and GET /api/me/sources (signed-in personal sources).
 * Never emits client preset slugs (hf-blog, arxiv-cscl, me-*, custom-*).
 */
export function resolveFollowableServerSources(
  corpusStats: CorpusStats | null,
  followedSources: readonly FollowedSource[],
): ServerSourceOption[] {
  const byKey = new Map<string, ServerSourceOption>();

  for (const shared of corpusStats?.sources ?? []) {
    const id = shared.source_id.trim();
    if (!id) continue;
    byKey.set(sourceTupleKey(shared.kind, shared.locator), {
      sourceId: id,
      name: shared.name.trim() || shared.locator,
      kind: shared.kind,
      locator: shared.locator,
      liveCount: shared.live_count,
      personal: false,
    });
  }

  for (const src of followedSources) {
    const serverId = src.serverId?.trim();
    if (!serverId) continue;
    const key = sourceTupleKey(src.kind, src.locator);
    if (byKey.has(key)) {
      // Shared corpus row already represents this (kind, locator) with its shared server source_id.
      continue;
    }
    byKey.set(key, {
      sourceId: serverId,
      name: src.name.trim() || src.locator,
      kind: src.kind,
      locator: src.locator,
      liveCount: null,
      personal: true,
    });
  }

  return Array.from(byKey.values());
}

/**
 * Filters a list of candidate source IDs down to known server-resolved IDs only.
 * Rejects any client-only slug (hf-blog, arxiv-cscl, me-*, custom-*).
 */
export function filterValidServerSourceIds(
  sourceIds: readonly string[],
  knownServerIds?: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of sourceIds) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    if (knownServerIds && knownServerIds.size > 0 && !knownServerIds.has(id)) {
      continue;
    }
    if (
      id.startsWith("me-") ||
      id.startsWith("custom-") ||
      id === "hf-blog" ||
      id === "arxiv-cscl" ||
      id === "langgraph-rel" ||
      id === "cloudflare-eng" ||
      id === "python-insider"
    ) {
      continue;
    }
    seen.add(id);
    valid.push(id);
  }
  return valid;
}

export function buildActiveProfileInput(params: {
  profile: UserProfile;
  sourceIds: readonly string[];
  articleLanguage: ArticleLanguageFilter;
  knownServerIds?: ReadonlySet<string>;
  useDefaultInterestsFallback?: boolean;
}): ProfileInput {
  const {
    profile,
    sourceIds,
    articleLanguage,
    knownServerIds,
    useDefaultInterestsFallback = true,
  } = params;

  const trimmedInterests = profile.interests.map((item) => item.trim()).filter(Boolean).slice(0, 30);
  const interests =
    trimmedInterests.length > 0
      ? trimmedInterests
      : useDefaultInterestsFallback
        ? [...DISCOVER_DEFAULT_INTERESTS]
        : [];

  const excludedTopics = profile.excludes.map((item) => item.trim()).filter(Boolean).slice(0, 30);
  const cleanSourceIds = filterValidServerSourceIds(sourceIds, knownServerIds);
  const languages = articleLanguage === "vi" || articleLanguage === "en" ? [articleLanguage] : [];
  const contentKinds = profile.filters?.content_kinds ?? [];

  const filters: ProfileFiltersInput = {};
  if (cleanSourceIds.length > 0) filters.source_ids = cleanSourceIds;
  if (languages.length > 0) filters.languages = languages;
  if (contentKinds.length > 0) filters.content_kinds = [...contentKinds];

  const hasFilters = Object.keys(filters).length > 0;
  const name = profile.name.trim();
  const description = profile.desc.trim();

  return {
    ...(name ? { name } : {}),
    interests,
    ...(excludedTopics.length > 0 ? { excluded_topics: excludedTopics } : {}),
    ...(profile.filters || description ? { description } : {}),
    ...(hasFilters ? { filters } : {}),
  };
}

export function buildArticleIdsBriefRequest(params: {
  articleIds: readonly string[];
  profile: ProfileInput;
  days: number;
  outputLanguage: OutputLanguage;
}): BriefRequest {
  const uniqueIds = Array.from(
    new Set(params.articleIds.map((id) => id.trim()).filter(Boolean)),
  ).slice(0, MAX_SELECTED_ARTICLES);

  const safeProfile: ProfileInput =
    params.profile.interests.length > 0
      ? params.profile
      : { ...params.profile, interests: [...DISCOVER_DEFAULT_INTERESTS] };

  return {
    workspace: "user",
    profile: safeProfile,
    article_ids: uniqueIds,
    options: {
      days: params.days,
      language: params.outputLanguage,
    },
  };
}

export function formatRelativeTimeVi(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "Không rõ thời gian";
  const parsed = new Date(iso).getTime();
  if (Number.isNaN(parsed)) return iso;
  const diffSec = Math.floor((nowMs - parsed) / 1000);
  if (diffSec < 60) return "Vừa xong";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} giờ trước`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays} ngày trước`;
  const diffMonths = Math.floor(diffDays / 30);
  return `${diffMonths} tháng trước`;
}

const shortTimeFormatter = new Intl.DateTimeFormat("vi-VN", {
  hour: "2-digit",
  minute: "2-digit",
});

export function formatShortTimeVi(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return shortTimeFormatter.format(date);
}
