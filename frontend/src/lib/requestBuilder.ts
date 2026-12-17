import type {
  BriefInput,
  BriefOptions,
  BriefRequest,
  CrawlMode,
  FilterContentKind,
  OutputLanguage,
  PastedArticle,
  ProfileFiltersInput,
  ServerLlmProvider,
  WebSourceInput,
} from "../api/types.ts";
import { validateModelId } from "./llmProviders.ts";
import { formatCount, MISSING_SOURCES_MESSAGE } from "./messages.ts";
import { validateWebUrl } from "./urls.ts";

export const DEFAULT_TOP_K = 5;
export const MAX_PASTE_TEXT_CHARS = 200_000;
export const MAX_PASTE_ARTICLES = 50;
export const MAX_UPLOAD_FILES = 10;
export const MAX_WEB_URLS = 10;
export const MAX_WEB_SOURCES = 10;

const GITHUB_LOCATOR_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ARXIV_LOCATOR_RE = /^[a-z-]+(\.[A-Za-z-]+)?$/;
const FEED_URL_HINT_RE =
  /(?:^|[/?&._-])(rss|atom|feed|feeds)(?:$|[/?&.=_-])|\.(?:xml|rss|atom)(?:$|[?#])/i;

export function inferCustomSourceKind(url: string): "rss" | "web" {
  return FEED_URL_HINT_RE.test(url.trim()) ? "rss" : "web";
}

export function validateSourceInput(source: WebSourceInput): string | null {
  const locator = source.locator.trim();
  if (!locator) {
    return "Định danh nguồn tin không được để trống.";
  }
  if (source.kind === "rss" || source.kind === "web") {
    return validateWebUrl(locator);
  }
  if (source.kind === "github") {
    if (
      !GITHUB_LOCATOR_RE.test(locator) ||
      locator.split("/").some((part) => part === "." || part === "..")
    ) {
      return "Nguồn GitHub phải có dạng owner/repo hợp lệ.";
    }
    return null;
  }
  if (source.kind === "arxiv") {
    if (!ARXIV_LOCATOR_RE.test(locator)) {
      return "Danh mục arXiv không hợp lệ (ví dụ: cs.CL).";
    }
    return null;
  }
  return "Loại nguồn tin không được hỗ trợ.";
}

export interface ArticleDraft {
  key: string;
  title: string;
  publishedAt: string;
  content: string;
}

export interface DevOptionsDraft {
  enabled: boolean;
  provider: "" | ServerLlmProvider;
  model: string;
  verify: boolean;
  backend: NonNullable<BriefOptions["backend"]>;
  embedding: NonNullable<BriefOptions["embedding"]>;
  dataset: NonNullable<BriefOptions["dataset"]>;
  deduplicate: boolean;
  history: boolean;
  routing: boolean;
  multi_agent: boolean;
  max_rounds: number;
  candidate_k: number;
  as_of: string;
}

export const DEV_OPTION_BOUNDS = {
  max_rounds: { min: 1, max: 2 },
  candidate_k: { min: 1, max: 200 },
} as const;

export const INITIAL_DEV_OPTIONS: DevOptionsDraft = {
  enabled: false,
  provider: "",
  model: "",
  verify: true,
  backend: "auto",
  embedding: "lsa",
  dataset: "live",
  deduplicate: true,
  history: true,
  routing: true,
  multi_agent: false,
  max_rounds: 1,
  candidate_k: 20,
  as_of: "",
};

type SourceDraft =
  | { tab: "paste"; mode: "text" | "articles"; text: string; articles: ArticleDraft[] }
  | { tab: "upload"; files: File[] }
  | { tab: "web"; urlsText: string; crawl: CrawlMode; respectRobots?: boolean }
  | { tab: "sources"; sources: WebSourceInput[] };

export interface BriefDraft {
  source: SourceDraft;
  profileName?: string;
  interests: string[];
  excluded: string[];
  description: string;
  profileFilters?: ProfileFiltersInput;
  contentKinds: FilterContentKind[];
  languagesText: string;
  topK: number;
  days: number;
  outputLanguage: OutputLanguage;
  devOptions?: DevOptionsDraft;
}

export interface SubmitBriefPayload {
  request: BriefRequest;
  files?: Record<string, File>;
}

type ValidationError = { error: string };

export function parseCommaList(raw: string): string[] {
  return [...new Set(raw.split(/[,;\n]/).map((item) => item.trim()).filter(Boolean))];
}

function toUtcIso(dateTime: string): string | null {
  const parsed = new Date(dateTime.trim());
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function buildInputs(source: SourceDraft): {
  inputs: BriefInput[];
  files?: Record<string, File>;
} | ValidationError {
  if (source.tab === "paste") {
    if (source.mode === "text") {
      const text = source.text.trim();
      if (!text) return { error: "Vui lòng dán nội dung văn bản nguồn trước khi tạo bản tin." };
      if (text.length > MAX_PASTE_TEXT_CHARS) {
        return { error: `Văn bản vượt quá giới hạn ${formatCount(MAX_PASTE_TEXT_CHARS)} ký tự.` };
      }
      return { inputs: [{ origin_type: "paste", text }] };
    }

    const { articles } = source;
    if (articles.length === 0 || articles.length > MAX_PASTE_ARTICLES) {
      return { error: `Danh sách bài viết phải có từ 1 đến ${MAX_PASTE_ARTICLES} mục.` };
    }

    const payload: PastedArticle[] = [];
    for (const [index, row] of articles.entries()) {
      const content = row.content.trim();
      const title = row.title.trim();
      if (!content) return { error: `Bài viết #${index + 1} chưa có nội dung.` };
      if (content.length > MAX_PASTE_TEXT_CHARS) {
        return { error: `Nội dung bài viết #${index + 1} vượt quá ${formatCount(MAX_PASTE_TEXT_CHARS)} ký tự.` };
      }
      if (title.length > 300) return { error: `Tiêu đề bài viết #${index + 1} vượt quá 300 ký tự.` };
      const entry: PastedArticle = { content };
      if (title) entry.title = title;
      if (row.publishedAt.trim()) {
        const iso = toUtcIso(row.publishedAt);
        if (!iso) return { error: `Thời gian xuất bản của bài viết #${index + 1} không hợp lệ.` };
        entry.published_at = iso;
      }
      payload.push(entry);
    }
    return { inputs: [{ origin_type: "paste", articles: payload }] };
  }

  if (source.tab === "upload") {
    if (source.files.length === 0) {
      return { error: "Vui lòng chọn ít nhất một tệp .txt hoặc .md để tải lên." };
    }
    if (source.files.length > MAX_UPLOAD_FILES) {
      return { error: `Chỉ được tải tối đa ${MAX_UPLOAD_FILES} tệp trong một lần chạy.` };
    }
    const files: Record<string, File> = {};
    const inputs: BriefInput[] = source.files.map((file, index) => {
      const fieldName = `file_${index}`;
      files[fieldName] = file;
      return { origin_type: "upload", file_field: fieldName };
    });
    return { inputs, files };
  }

  if (source.tab === "sources") {
    if (source.sources.length === 0) {
      return { error: MISSING_SOURCES_MESSAGE };
    }
    if (source.sources.length > MAX_WEB_SOURCES) {
      return { error: `Chỉ được theo dõi tối đa ${MAX_WEB_SOURCES} nguồn tin trong một lần tổng hợp.` };
    }
    const normalizedSources: WebSourceInput[] = [];
    for (const [index, entry] of source.sources.entries()) {
      const locator = entry.locator.trim();
      const name = entry.name?.trim();
      const validationError = validateSourceInput({ ...entry, locator });
      if (validationError) {
        return { error: `Nguồn #${index + 1}: ${validationError}` };
      }
      normalizedSources.push({
        kind: entry.kind,
        locator,
        ...(name ? { name } : {}),
      });
    }
    return {
      inputs: [{ origin_type: "web", sources: normalizedSources, crawl: "fetch" }],
    };
  }

  const urls = source.urlsText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (urls.length === 0) return { error: "Vui lòng nhập ít nhất 1 URL bài viết." };
  if (urls.length > MAX_WEB_URLS) {
    return { error: `Chỉ được nhập tối đa ${MAX_WEB_URLS} URL mỗi lần chạy.` };
  }
  for (const [index, url] of urls.entries()) {
    const error = validateWebUrl(url);
    if (error) return { error: `URL dòng ${index + 1}: ${error}` };
  }
  return {
    inputs: [
      {
        origin_type: "web",
        urls,
        crawl: source.crawl,
        ...(source.respectRobots === false ? { respect_robots: false } : {}),
      },
    ],
  };
}

function isIntegerInRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function buildBriefRequest(draft: BriefDraft): SubmitBriefPayload | ValidationError {
  const { interests, excluded, contentKinds, topK, days, devOptions } = draft;
  const description = draft.profileFilters ? draft.description : draft.description.trim();
  if (interests.length === 0) return { error: "Vui lòng nhập ít nhất 1 chủ đề quan tâm (tối đa 30 chủ đề)." };
  if (interests.length > 30) return { error: "Tối đa 30 chủ đề quan tâm." };
  if (interests.some((item) => item.length > 100)) {
    return { error: "Mỗi chủ đề quan tâm không vượt quá 100 ký tự." };
  }
  if (excluded.length > 30) return { error: "Tối đa 30 chủ đề loại trừ." };
  if (excluded.some((item) => item.length > 100)) {
    return { error: "Mỗi chủ đề loại trừ không vượt quá 100 ký tự." };
  }
  if (description.length > 1000) return { error: "Mô tả hồ sơ không vượt quá 1000 ký tự." };
  if (!isIntegerInRange(topK, 1, 20)) return { error: "Số mục tối đa (top_k) phải là số nguyên từ 1 đến 20." };
  if (!isIntegerInRange(days, 1, 90)) return { error: "Khoảng thời gian lọc (days) phải là số nguyên từ 1 đến 90 ngày." };

  const built = buildInputs(draft.source);
  if ("error" in built) return built;

  const options: BriefOptions = { top_k: topK, days, language: draft.outputLanguage };
  if (devOptions?.enabled) {
    for (const name of ["max_rounds", "candidate_k"] as const) {
      const { min, max } = DEV_OPTION_BOUNDS[name];
      if (!isIntegerInRange(devOptions[name], min, max)) {
        return { error: `${name} phải là số nguyên từ ${min} đến ${max}.` };
      }
    }
    const trimmedModel = devOptions.model.trim();
    if (trimmedModel.length > 0) {
      if (devOptions.provider === "local") {
        return { error: "Không thể chỉ định Model ID khi chọn nhà cung cấp Local." };
      }
      const modelError = validateModelId(trimmedModel);
      if (modelError) {
        return { error: modelError };
      }
    }
    const { enabled: _enabled, as_of, provider, model: _model, ...overrides } = devOptions;
    void _enabled;
    void _model;
    Object.assign(options, overrides);
    if (provider !== "") {
      options.provider = provider;
    }
    if (trimmedModel.length > 0) {
      options.model = trimmedModel;
    }
    const asOfIso = as_of ? toUtcIso(`${as_of.trim()}Z`) : null;
    if (asOfIso) options.as_of = asOfIso;
  }

  const languages = parseCommaList(draft.languagesText);
  const filters = draft.profileFilters ?? {
    ...(contentKinds.length > 0 ? { content_kinds: contentKinds } : {}),
    ...(languages.length > 0 ? { languages } : {}),
  };
  const profileName = draft.profileName?.trim();
  return {
    request: {
      profile: {
        ...(profileName ? { name: profileName } : {}),
        interests,
        ...(excluded.length > 0 ? { excluded_topics: excluded } : {}),
        ...(draft.profileFilters || description ? { description } : {}),
        ...(draft.profileFilters || contentKinds.length > 0 || languages.length > 0 ? { filters } : {}),
      },
      inputs: built.inputs,
      options,
    },
    files: built.files,
  };
}
