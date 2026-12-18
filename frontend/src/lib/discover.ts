import type {
  BriefRequest,
  CorpusStats,
  DiscoverTopic,
  OutputLanguage,
  ProfileFiltersInput,
  ProfileInput,
  SourceKind,
} from "../api/types.ts";
import type { FollowedSource, ProfileDetails } from "./presets.ts";

export const MAX_SELECTED_ARTICLES = 10;

export const DISCOVER_DEFAULT_INTERESTS: readonly string[] = [
  "llm",
  "rag",
  "ai agent",
  "open source",
  "cybersecurity",
];

export type ProfileSelection = { kind: "default" } | { kind: "saved"; id: string };

export const DEFAULT_PROFILE_SELECTION = { kind: "default" } as const;

export function profileSelectionKey(selection: ProfileSelection): string {
  return selection.kind === "saved" ? `saved:${selection.id}` : "default";
}

export const DEFAULT_DISCOVER_PROFILE: ProfileDetails = {
  name: "Mặc định",
  desc: "",
  interests: [...DISCOVER_DEFAULT_INTERESTS],
  excludes: [],
  defaultInterests: [...DISCOVER_DEFAULT_INTERESTS],
  defaultExcludes: [],
};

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

export interface ServerSourceOption {
  sourceId: string;
  aliasIds: string[];
  name: string;
  kind: SourceKind;
  locator: string;
  liveCount: number | null;
}

function sourceTupleKey(kind: string, locator: string): string {
  return `${kind}\n${locator}`;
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
      aliasIds: [id],
      name: shared.name.trim() || shared.locator,
      kind: shared.kind,
      locator: shared.locator,
      liveCount: shared.live_count,
    });
  }

  for (const src of followedSources) {
    const serverId = src.serverId?.trim();
    if (!serverId) continue;
    const key = sourceTupleKey(src.kind, src.locator);
    const shared = byKey.get(key);
    byKey.set(key, {
      sourceId: serverId,
      aliasIds: [...new Set([serverId, ...(shared?.aliasIds ?? [])])],
      name: src.name.trim() || shared?.name || src.locator,
      kind: src.kind,
      locator: src.locator,
      liveCount: shared?.liveCount ?? null,
    });
  }

  return Array.from(byKey.values());
}

export function buildActiveProfileInput(profile: ProfileDetails, selection: ProfileSelection): ProfileInput {
  const filters: ProfileFiltersInput = {};
  for (const key of ["source_ids", "languages", "content_kinds"] as const) {
    const values = profile.filters?.[key];
    if (values?.length) Object.assign(filters, { [key]: values });
  }

  const hasFilters = Object.keys(filters).length > 0;
  const name = profile.name.trim();
  const description = profile.desc.trim();

  return {
    ...(selection.kind === "saved" ? { id: selection.id } : {}),
    ...(name ? { name } : {}),
    interests: profile.interests,
    excluded_topics: profile.excludes,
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

  return {
    workspace: "user",
    profile: params.profile,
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
