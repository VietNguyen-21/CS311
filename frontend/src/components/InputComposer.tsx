import {
  ChevronDown,
  ChevronUp,
  FileText,
  Globe,
  Info,
  Loader2,
  Play,
  Sliders,
  Square,
  Upload,
} from "lucide-react";
import { useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type {
  BriefInput,
  BriefOptions,
  BriefRequest,
  CrawlMode,
  FilterContentKind,
  OriginType,
  OutputLanguage,
  PastedArticle,
} from "../api/types.ts";
import { CONTENT_KIND_LABELS, formatCount } from "../lib/messages.ts";
import { validateWebUrl } from "../lib/urls.ts";
import {
  MAX_PASTE_ARTICLES,
  MAX_PASTE_TEXT_CHARS,
  MAX_WEB_URLS,
  PastePanel,
  UploadPanel,
  WebPanel,
} from "./ComposerInputs.tsx";
import type { ArticleDraft } from "./ComposerInputs.tsx";
import { DevOptionsPanel, INITIAL_DEV_OPTIONS } from "./DevOptionsPanel.tsx";
import type { DevOptionsDraft } from "./DevOptionsPanel.tsx";

export interface SubmitBriefPayload {
  request: BriefRequest;
  files?: Record<string, File>;
}

interface InputComposerProps {
  activeTab: OriginType;
  onTabChange: (tab: OriginType) => void;
  hasByok: boolean;
  devMode: boolean;
  isRunning: boolean;
  hasResult: boolean;
  onOpenByok: () => void;
  onSubmit: (payload: SubmitBriefPayload) => void;
  onCancel: () => void;
}

const TABS: ReadonlyArray<{ id: OriginType; label: string; testId: string }> = [
  { id: "paste", label: "Dán văn bản", testId: "tab-paste" },
  { id: "upload", label: "Tải tệp .txt / .md", testId: "tab-upload" },
  { id: "web", label: "URL / Crawl Web", testId: "tab-web" },
];

const ALL_CONTENT_KINDS: readonly FilterContentKind[] = [
  "full_text",
  "abstract",
  "feed_summary",
  "release_notes",
];

function parseCommaList(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,;\n]/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );
}

function toUtcIso(localDateTime: string): string | null {
  const trimmed = localDateTime.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

export function InputComposer({
  activeTab,
  onTabChange,
  hasByok,
  devMode,
  isRunning,
  hasResult,
  onOpenByok,
  onSubmit,
  onCancel,
}: InputComposerProps) {
  const [collapsed, setCollapsed] = useState(false);

  // Tab 1: paste
  const [pasteMode, setPasteMode] = useState<"text" | "articles">("text");
  const [singleText, setSingleText] = useState("");
  const [articles, setArticles] = useState<ArticleDraft[]>([
    { key: "art-initial-0", title: "", publishedAt: "", content: "" },
  ]);

  // Tab 2: upload
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);

  // Tab 3: web
  const [urlsText, setUrlsText] = useState("");
  const [crawlMode, setCrawlMode] = useState<CrawlMode>("fetch");

  // Profile & run options
  const [interestsText, setInterestsText] = useState("");
  const [excludedText, setExcludedText] = useState("");
  const [description, setDescription] = useState("");
  const [contentKinds, setContentKinds] = useState<FilterContentKind[]>([]);
  const [languagesText, setLanguagesText] = useState("");
  const [topK, setTopK] = useState(10);
  const [days, setDays] = useState(7);
  const [outputLanguage, setOutputLanguage] = useState<OutputLanguage>("en");
  const [showFilters, setShowFilters] = useState(false);

  // Dev overrides (only applied when devMode === true)
  const [devOptions, setDevOptions] = useState<DevOptionsDraft>(INITIAL_DEV_OPTIONS);
  const [validationError, setValidationError] = useState<string | null>(null);

  const effectiveCrawl: CrawlMode = hasByok ? crawlMode : "fetch";
  const parsedInterests = parseCommaList(interestsText);
  const parsedExcluded = parseCommaList(excludedText);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex = (index + delta + TABS.length) % TABS.length;
    onTabChange(TABS[nextIndex].id);
  };

  const toggleContentKind = (kind: FilterContentKind) => {
    setContentKinds((prev) =>
      prev.includes(kind) ? prev.filter((item) => item !== kind) : [...prev, kind],
    );
  };

  const buildInputs = (): { inputs: BriefInput[]; filesMap?: Record<string, File>; error?: string } => {
    if (activeTab === "paste") {
      if (pasteMode === "text") {
        const trimmed = singleText.trim();
        if (!trimmed) {
          return { inputs: [], error: "Vui lòng dán nội dung văn bản nguồn trước khi tạo bản tin." };
        }
        if (trimmed.length > MAX_PASTE_TEXT_CHARS) {
          return {
            inputs: [],
            error: `Văn bản vượt quá giới hạn ${formatCount(MAX_PASTE_TEXT_CHARS)} ký tự.`,
          };
        }
        return { inputs: [{ origin_type: "paste", text: trimmed }] };
      }

      if (articles.length === 0 || articles.length > MAX_PASTE_ARTICLES) {
        return {
          inputs: [],
          error: `Danh sách bài viết phải có từ 1 đến ${MAX_PASTE_ARTICLES} mục.`,
        };
      }

      const payloadArticles: PastedArticle[] = [];
      for (let i = 0; i < articles.length; i += 1) {
        const row = articles[i];
        const content = row.content.trim();
        if (!content) {
          return {
            inputs: [],
            error: `Bài viết #${i + 1} chưa có nội dung.`,
          };
        }
        const title = row.title.trim();
        if (title.length > 300) {
          return {
            inputs: [],
            error: `Tiêu đề bài viết #${i + 1} vượt quá 300 ký tự.`,
          };
        }
        const entry: PastedArticle = { content };
        if (title.length > 0) {
          entry.title = title;
        }
        if (row.publishedAt.trim().length > 0) {
          const iso = toUtcIso(row.publishedAt);
          if (!iso) {
            return {
              inputs: [],
              error: `Thời gian xuất bản của bài viết #${i + 1} không hợp lệ.`,
            };
          }
          entry.published_at = iso;
        }
        payloadArticles.push(entry);
      }

      return { inputs: [{ origin_type: "paste", articles: payloadArticles }] };
    }

    if (activeTab === "upload") {
      if (files.length === 0) {
        return {
          inputs: [],
          error: "Vui lòng chọn ít nhất một tệp .txt hoặc .md để tải lên.",
        };
      }
      const filesMap: Record<string, File> = {};
      const inputs: BriefInput[] = files.map((file, index) => {
        const fieldName = `file_${index}`;
        filesMap[fieldName] = file;
        return { origin_type: "upload", file_field: fieldName };
      });
      return { inputs, filesMap };
    }

    // activeTab === "web"
    const lines = urlsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return { inputs: [], error: "Vui lòng nhập ít nhất 1 URL bài viết." };
    }
    if (lines.length > MAX_WEB_URLS) {
      return { inputs: [], error: `Chỉ được nhập tối đa ${MAX_WEB_URLS} URL mỗi lần chạy.` };
    }
    for (let i = 0; i < lines.length; i += 1) {
      const urlErr = validateWebUrl(lines[i]);
      if (urlErr) {
        return { inputs: [], error: `URL dòng ${i + 1}: ${urlErr}` };
      }
    }
    return {
      inputs: [{ origin_type: "web", urls: lines, crawl: effectiveCrawl }],
    };
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setValidationError(null);

    if (parsedInterests.length === 0) {
      setValidationError("Vui lòng nhập ít nhất 1 chủ đề quan tâm (tối đa 30 chủ đề).");
      return;
    }
    if (parsedInterests.length > 30) {
      setValidationError("Tối đa 30 chủ đề quan tâm.");
      return;
    }
    if (parsedInterests.some((item) => item.length > 100)) {
      setValidationError("Mỗi chủ đề quan tâm không vượt quá 100 ký tự.");
      return;
    }
    if (parsedExcluded.length > 30) {
      setValidationError("Tối đa 30 chủ đề loại trừ.");
      return;
    }
    if (description.trim().length > 1000) {
      setValidationError("Mô tả hồ sơ không vượt quá 1000 ký tự.");
      return;
    }
    if (topK < 1 || topK > 20 || Number.isNaN(topK)) {
      setValidationError("Số mục tối đa (top_k) phải nằm trong khoảng 1–20.");
      return;
    }
    if (days < 1 || days > 90 || Number.isNaN(days)) {
      setValidationError("Khoảng thời gian lọc (days) phải nằm trong khoảng 1–90 ngày.");
      return;
    }

    const built = buildInputs();
    if (built.error) {
      setValidationError(built.error);
      return;
    }

    const parsedLanguages = parseCommaList(languagesText);
    const filters =
      contentKinds.length > 0 || parsedLanguages.length > 0
        ? {
            ...(contentKinds.length > 0 ? { content_kinds: contentKinds } : {}),
            ...(parsedLanguages.length > 0 ? { languages: parsedLanguages } : {}),
          }
        : undefined;

    const options: BriefOptions = {
      top_k: topK,
      days,
      language: outputLanguage,
    };

    if (devMode && devOptions.enabled) {
      options.verify = devOptions.verify;
      options.backend = devOptions.backend;
      options.embedding = devOptions.embedding;
      options.dataset = devOptions.dataset;
      options.deduplicate = devOptions.deduplicate;
      options.history = devOptions.history;
      options.routing = devOptions.routing;
      options.multi_agent = devOptions.multi_agent;
      options.max_rounds = devOptions.max_rounds;
      options.candidate_k = devOptions.candidate_k;
      const asOfIso = toUtcIso(devOptions.as_of);
      if (asOfIso) {
        options.as_of = asOfIso;
      }
    }

    const request: BriefRequest = {
      profile: {
        interests: parsedInterests,
        ...(parsedExcluded.length > 0 ? { excluded_topics: parsedExcluded } : {}),
        ...(description.trim().length > 0 ? { description: description.trim() } : {}),
        ...(filters ? { filters } : {}),
      },
      inputs: built.inputs,
      options,
    };

    onSubmit({ request, files: built.filesMap });
  };

  return (
    <section
      aria-label="Bộ nhập nguồn và hồ sơ"
      className="rounded-lg border border-border bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <h2 className="font-serif text-base font-semibold text-ink sm:text-lg">
            Nguồn đầu vào & Hồ sơ kiểm chứng
          </h2>
        </div>

        {hasResult && (
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center gap-1 rounded-md border border-border bg-bg px-2.5 py-1 text-xs font-medium text-ink-muted transition-colors duration-150 hover:text-ink sm:min-h-[38px]"
          >
            {collapsed ? (
              <>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mở bộ nhập</span>
              </>
            ) : (
              <>
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Thu gọn bộ nhập</span>
              </>
            )}
          </button>
        )}
      </div>

      {!collapsed && (
        <form onSubmit={handleSubmit} className="space-y-5 p-4 sm:p-5">
          {/* Tabs */}
          <div
            role="tablist"
            aria-label="Chọn nguồn dữ liệu đầu vào"
            className="flex flex-wrap gap-1.5 border-b border-border pb-3"
          >
            {TABS.map((tab, index) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`composer-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls={`composer-panel-${tab.id}`}
                  data-testid={tab.testId}
                  onClick={() => {
                    onTabChange(tab.id);
                    setValidationError(null);
                  }}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                  className={`inline-flex min-h-[44px] items-center gap-2 rounded-md border px-3.5 py-2 text-sm font-medium transition-colors duration-150 sm:min-h-[38px] ${
                    selected
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-transparent bg-bg text-ink-muted hover:border-border hover:text-ink"
                  }`}
                >
                  {tab.id === "paste" && <FileText className="h-4 w-4" aria-hidden="true" />}
                  {tab.id === "upload" && <Upload className="h-4 w-4" aria-hidden="true" />}
                  {tab.id === "web" && <Globe className="h-4 w-4" aria-hidden="true" />}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Active tab panel */}
          <div
            role="tabpanel"
            id={`composer-panel-${activeTab}`}
            aria-labelledby={`composer-tab-${activeTab}`}
          >
            {activeTab === "paste" && (
              <PastePanel
                pasteMode={pasteMode}
                onPasteModeChange={setPasteMode}
                singleText={singleText}
                onSingleTextChange={setSingleText}
                articles={articles}
                onArticlesChange={setArticles}
              />
            )}

            {activeTab === "upload" && (
              <UploadPanel
                files={files}
                onFilesChange={setFiles}
                fileError={fileError}
                onFileErrorChange={setFileError}
              />
            )}

            {activeTab === "web" && (
              <WebPanel
                urlsText={urlsText}
                onUrlsTextChange={setUrlsText}
                crawlMode={effectiveCrawl}
                onCrawlModeChange={setCrawlMode}
                hasByok={hasByok}
                onOpenByok={onOpenByok}
              />
            )}
          </div>

          {/* Profile & core run options */}
          <div className="space-y-4 border-t border-border pt-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor="profile-interests" className="text-sm font-medium text-ink">
                    Chủ đề quan tâm <span className="text-contradicted">*</span>
                  </label>
                  <span className="font-mono text-xs tabular-nums text-ink-muted">
                    {parsedInterests.length} / 30
                  </span>
                </div>
                <input
                  id="profile-interests"
                  name="interests"
                  type="text"
                  value={interestsText}
                  onChange={(event) => {
                    setInterestsText(event.target.value);
                    setValidationError(null);
                  }}
                  placeholder="Ví dụ: LLM evaluation, RAG, bảo mật AI…"
                  className="mt-1.5 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-placeholder"
                />
                <p className="mt-1 text-xs text-ink-muted">
                  Ngăn cách nhiều chủ đề bằng dấu phẩy. Dùng để xếp hạng và tô sáng từ khóa khớp.
                </p>
              </div>

              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor="profile-excluded" className="text-sm font-medium text-ink">
                    Chủ đề loại trừ <span className="font-normal text-ink-muted">(tùy chọn)</span>
                  </label>
                  <span className="font-mono text-xs tabular-nums text-ink-muted">
                    {parsedExcluded.length} / 30
                  </span>
                </div>
                <input
                  id="profile-excluded"
                  name="excluded_topics"
                  type="text"
                  value={excludedText}
                  onChange={(event) => setExcludedText(event.target.value)}
                  placeholder="Ví dụ: crypto, quảng cáo…"
                  className="mt-1.5 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-placeholder"
                />
                <p className="mt-1 text-xs text-ink-muted">
                  Bài viết chứa chủ đề loại trừ sẽ bị lọc hoàn toàn trước bước truy xuất.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="option-top-k" className="block text-xs font-medium text-ink">
                  Số mục tối đa (<span className="font-mono">top_k</span>, 1–20)
                </label>
                <input
                  id="option-top-k"
                  name="top_k"
                  type="number"
                  min={1}
                  max={20}
                  value={topK}
                  onChange={(event) => setTopK(Number(event.target.value))}
                  className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-ink"
                />
              </div>

              <div>
                <label htmlFor="option-days" className="block text-xs font-medium text-ink">
                  Cửa sổ ngày (<span className="font-mono">days</span>, 1–90)
                </label>
                <input
                  id="option-days"
                  name="days"
                  type="number"
                  min={1}
                  max={90}
                  value={days}
                  onChange={(event) => setDays(Number(event.target.value))}
                  className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm tabular-nums text-ink"
                />
              </div>

              <div>
                <label htmlFor="option-language" className="block text-xs font-medium text-ink">
                  Ngôn ngữ đầu ra
                </label>
                <select
                  id="option-language"
                  name="language"
                  value={outputLanguage}
                  onChange={(event) => setOutputLanguage(event.target.value as OutputLanguage)}
                  className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink"
                >
                  <option value="en">Tiếng Anh (en)</option>
                  <option value="vi">Tiếng Việt (vi)</option>
                </select>
              </div>
            </div>

            {outputLanguage === "vi" && !hasByok && (
              <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-bg px-3 py-2 text-xs text-warning">
                <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p>
                  Dịch sang tiếng Việt cần khóa BYOK. Ở chế độ Local hiện tại, tiến trình vẫn chạy
                  bình thường nhưng sẽ kèm cảnh báo{" "}
                  <span className="font-mono font-medium" translate="no">
                    translation_requires_byok
                  </span>
                  .
                </p>
              </div>
            )}

            {/* Progressive disclosure: description & filters */}
            <div>
              <button
                type="button"
                aria-expanded={showFilters}
                onClick={() => setShowFilters((prev) => !prev)}
                className="inline-flex min-h-[44px] items-center gap-1.5 text-xs font-medium text-ink-muted transition-colors duration-150 hover:text-ink sm:min-h-[38px]"
              >
                <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {showFilters
                    ? "Ẩn mô tả hồ sơ & bộ lọc nâng cao"
                    : "Hiện mô tả hồ sơ & bộ lọc loại tài liệu / ngôn ngữ nguồn"}
                </span>
              </button>

              {showFilters && (
                <div className="mt-3 space-y-3 rounded-md border border-border bg-bg/60 p-3.5">
                  <div>
                    <div className="flex items-baseline justify-between">
                      <label htmlFor="profile-description" className="text-xs font-medium text-ink">
                        Mô tả hồ sơ đọc tin (tùy chọn)
                      </label>
                      <span className="font-mono text-xs tabular-nums text-ink-muted">
                        {description.length} / 1000
                      </span>
                    </div>
                    <textarea
                      id="profile-description"
                      name="description"
                      rows={2}
                      maxLength={1000}
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      placeholder="Ưu tiên bài phân tích kỹ thuật chuyên sâu, benchmark có số liệu cụ thể…"
                      className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-placeholder"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <fieldset>
                      <legend className="text-xs font-medium text-ink">
                        Loại nội dung (để trống = tất cả)
                      </legend>
                      <div className="mt-1.5 grid grid-cols-2 gap-2">
                        {ALL_CONTENT_KINDS.map((kind) => (
                          <label
                            key={kind}
                            className="flex cursor-pointer items-center gap-2 rounded border border-border bg-surface px-2.5 py-2 text-xs text-ink"
                          >
                            <input
                              type="checkbox"
                              checked={contentKinds.includes(kind)}
                              onChange={() => toggleContentKind(kind)}
                              className="h-4 w-4 accent-accent"
                            />
                            <span>{CONTENT_KIND_LABELS[kind]}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    <div>
                      <label htmlFor="filter-languages" className="block text-xs font-medium text-ink">
                        Lọc ngôn ngữ bài nguồn (mã ISO, tùy chọn)
                      </label>
                      <input
                        id="filter-languages"
                        name="filter_languages"
                        type="text"
                        value={languagesText}
                        onChange={(event) => setLanguagesText(event.target.value)}
                        spellCheck={false}
                        placeholder="Ví dụ: en, vi…"
                        className="mt-1.5 w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-placeholder"
                      />
                      <p className="mt-1 text-xs text-ink-muted">
                        Bài viết không gắn nhãn ngôn ngữ vẫn được giữ lại.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {devMode && <DevOptionsPanel value={devOptions} onChange={setDevOptions} />}
          </div>

          {validationError && (
            <div
              role="alert"
              className="rounded-md border border-contradicted-border bg-contradicted-bg px-3.5 py-2.5 text-sm text-contradicted"
            >
              {validationError}
            </div>
          )}

          {/* Action bar */}
          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-border pt-4">
            {isRunning && (
              <button
                type="button"
                data-testid="cancel-brief-btn"
                onClick={onCancel}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-ink transition-colors duration-150 hover:border-ink/40 hover:bg-bg sm:min-h-[40px]"
              >
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>Hủy</span>
              </button>
            )}

            <button
              type="submit"
              data-testid="run-brief-btn"
              disabled={isRunning}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-accent px-5 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-65 sm:min-h-[40px]"
            >
              {isRunning ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <span>Đang kiểm chứng…</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" aria-hidden="true" />
                  <span>Tạo bản tin</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
