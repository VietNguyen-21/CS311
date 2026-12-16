import { FileText, Globe, Plus, Trash2, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import type { ChangeEvent, DragEvent } from "react";
import type { CrawlMode } from "../api/types.ts";
import { formatCount, formatFileSize } from "../lib/messages.ts";

export interface ArticleDraft {
  key: string;
  title: string;
  publishedAt: string;
  content: string;
}

export const MAX_PASTE_TEXT_CHARS = 200_000;
export const MAX_PASTE_ARTICLES = 50;
export const MAX_UPLOAD_FILES = 10;
export const MAX_SINGLE_FILE_BYTES = 1_048_576;
export const MAX_TOTAL_UPLOAD_BYTES = 4_194_304;
export const MAX_WEB_URLS = 10;

interface PastePanelProps {
  pasteMode: "text" | "articles";
  onPasteModeChange: (mode: "text" | "articles") => void;
  singleText: string;
  onSingleTextChange: (value: string) => void;
  articles: ArticleDraft[];
  onArticlesChange: (next: ArticleDraft[]) => void;
}

export function PastePanel({
  pasteMode,
  onPasteModeChange,
  singleText,
  onSingleTextChange,
  articles,
  onArticlesChange,
}: PastePanelProps) {
  const addArticle = () => {
    if (articles.length >= MAX_PASTE_ARTICLES) {
      return;
    }
    onArticlesChange([
      ...articles,
      { key: `art-${Date.now()}-${articles.length}`, title: "", publishedAt: "", content: "" },
    ]);
  };

  const updateArticle = (index: number, patch: Partial<ArticleDraft>) => {
    const next = articles.slice();
    next[index] = { ...next[index], ...patch };
    onArticlesChange(next);
  };

  const removeArticle = (index: number) => {
    if (articles.length <= 1) {
      return;
    }
    onArticlesChange(articles.filter((_, idx) => idx !== index));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="radiogroup"
          aria-label="Kiểu dán văn bản"
          className="inline-flex rounded-md border border-border bg-bg p-0.5"
        >
          <button
            type="button"
            role="radio"
            aria-checked={pasteMode === "text"}
            data-testid="paste-mode-text"
            onClick={() => onPasteModeChange("text")}
            className={`min-h-[44px] rounded-xs px-3 py-1.5 text-xs font-medium transition-colors duration-150 sm:min-h-[38px] ${
              pasteMode === "text"
                ? "bg-surface text-ink shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            Một văn bản dài
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={pasteMode === "articles"}
            data-testid="paste-mode-articles"
            onClick={() => onPasteModeChange("articles")}
            className={`min-h-[44px] rounded-xs px-3 py-1.5 text-xs font-medium transition-colors duration-150 sm:min-h-[38px] ${
              pasteMode === "articles"
                ? "bg-surface text-ink shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            Danh sách bài viết ({articles.length}/{MAX_PASTE_ARTICLES})
          </button>
        </div>

        <p className="text-xs text-ink-muted">
          Mỗi mục cần từ <span className="font-mono font-medium">30</span> ký tự trở lên (ngắn hơn
          sẽ bị bỏ qua với cảnh báo{" "}
          <span className="font-mono" translate="no">
            content_too_short
          </span>
          ).
        </p>
      </div>

      {pasteMode === "text" ? (
        <div>
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="paste-single-text" className="text-sm font-medium text-ink">
              Nội dung văn bản nguồn
            </label>
            <span className="font-mono text-xs tabular-nums text-ink-muted">
              {formatCount(singleText.length)} / {formatCount(MAX_PASTE_TEXT_CHARS)} ký tự
            </span>
          </div>
          <textarea
            id="paste-single-text"
            name="paste_text"
            rows={6}
            maxLength={MAX_PASTE_TEXT_CHARS}
            value={singleText}
            onChange={(event) => onSingleTextChange(event.target.value)}
            placeholder="Dán bài viết, ghi chú nghiên cứu hoặc thông cáo kỹ thuật cần kiểm chứng…"
            className="mt-1.5 w-full rounded-md border border-border bg-surface px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-ink-placeholder"
          />
        </div>
      ) : (
        <div className="space-y-3">
          {articles.map((article, index) => (
            <fieldset
              key={article.key}
              className="rounded-md border border-border bg-bg/60 p-3.5"
            >
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <legend className="font-mono text-xs font-medium text-ink-muted">
                  Bài viết #{index + 1}
                </legend>
                {articles.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeArticle(index)}
                    aria-label={`Xóa bài viết số ${index + 1}`}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded px-2 py-1 text-xs text-contradicted transition-colors duration-150 hover:bg-contradicted-bg sm:min-h-[36px]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xóa</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor={`article-title-${article.key}`}
                    className="block text-xs font-medium text-ink"
                  >
                    Tiêu đề <span className="font-normal text-ink-muted">(tùy chọn, ≤ 300)</span>
                  </label>
                  <input
                    id={`article-title-${article.key}`}
                    name={`article_title_${index}`}
                    type="text"
                    maxLength={300}
                    value={article.title}
                    onChange={(event) => updateArticle(index, { title: event.target.value })}
                    placeholder="Ví dụ: Đánh giá độ trung thực RAG 2026…"
                    className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-placeholder"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`article-date-${article.key}`}
                    className="block text-xs font-medium text-ink"
                  >
                    Thời gian xuất bản{" "}
                    <span className="font-normal text-ink-muted">(tùy chọn, đổi sang UTC)</span>
                  </label>
                  <input
                    id={`article-date-${article.key}`}
                    name={`article_date_${index}`}
                    type="datetime-local"
                    value={article.publishedAt}
                    onChange={(event) => updateArticle(index, { publishedAt: event.target.value })}
                    className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm text-ink"
                  />
                </div>
              </div>

              <div className="mt-3">
                <label
                  htmlFor={`article-content-${article.key}`}
                  className="block text-xs font-medium text-ink"
                >
                  Nội dung <span className="text-contradicted">*</span>
                </label>
                <textarea
                  id={`article-content-${article.key}`}
                  name={`article_content_${index}`}
                  rows={3}
                  maxLength={MAX_PASTE_TEXT_CHARS}
                  value={article.content}
                  onChange={(event) => updateArticle(index, { content: event.target.value })}
                  placeholder="Nhập tối thiểu 30 ký tự nội dung bài viết…"
                  className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm leading-relaxed text-ink placeholder:text-ink-placeholder"
                />
              </div>
            </fieldset>
          ))}

          {articles.length < MAX_PASTE_ARTICLES && (
            <button
              type="button"
              data-testid="add-article-btn"
              onClick={addArticle}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-dashed border-border bg-surface px-3.5 py-2 text-xs font-medium text-ink transition-colors duration-150 hover:border-accent hover:text-accent sm:min-h-[40px]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Thêm bài viết</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface UploadPanelProps {
  files: File[];
  onFilesChange: (next: File[]) => void;
  fileError: string | null;
  onFileErrorChange: (message: string | null) => void;
}

function isAllowedUploadFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return lower.endsWith(".txt") || lower.endsWith(".md");
}

export function UploadPanel({
  files,
  onFilesChange,
  fileError,
  onFileErrorChange,
}: UploadPanelProps) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);

  const mergeFiles = (incoming: FileList | File[]) => {
    const candidates = Array.from(incoming);
    if (candidates.length === 0) {
      return;
    }

    const errors: string[] = [];
    const accepted: File[] = [...files];
    let runningBytes = accepted.reduce((sum, item) => sum + item.size, 0);

    for (const file of candidates) {
      if (!isAllowedUploadFile(file)) {
        errors.push(`“${file.name}” không đúng định dạng (.txt hoặc .md).`);
        continue;
      }
      if (file.size > MAX_SINGLE_FILE_BYTES) {
        errors.push(`“${file.name}” vượt quá giới hạn 1 MB mỗi tệp.`);
        continue;
      }
      if (accepted.length >= MAX_UPLOAD_FILES) {
        errors.push(`Chỉ được tải tối đa ${MAX_UPLOAD_FILES} tệp trong một lần chạy.`);
        break;
      }
      if (runningBytes + file.size > MAX_TOTAL_UPLOAD_BYTES) {
        errors.push("Tổng dung lượng các tệp vượt quá giới hạn 4 MB.");
        continue;
      }
      accepted.push(file);
      runningBytes += file.size;
    }

    onFilesChange(accepted);
    onFileErrorChange(errors.length > 0 ? errors.join(" ") : null);
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) {
      mergeFiles(event.target.files);
    }
    event.target.value = "";
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files) {
      mergeFiles(event.dataTransfer.files);
    }
  };

  const removeFile = (index: number) => {
    onFilesChange(files.filter((_, idx) => idx !== index));
    onFileErrorChange(null);
  };

  return (
    <div className="space-y-3">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`flex flex-col items-center justify-center rounded-md border border-dashed px-4 py-7 text-center transition-colors duration-150 ${
          dragging
            ? "border-accent bg-accent-soft"
            : "border-border bg-bg/60 hover:border-ink/30"
        }`}
      >
        <Upload className="h-6 w-6 text-ink-muted" aria-hidden="true" />
        <p className="mt-2 text-sm font-medium text-ink">
          Kéo thả tệp <span className="font-mono">.txt</span> hoặc{" "}
          <span className="font-mono">.md</span> vào đây
        </p>
        <p className="mt-1 text-xs text-ink-muted">
          Tối đa {MAX_UPLOAD_FILES} tệp · ≤ 1 MB mỗi tệp · ≤ 4 MB tổng dung lượng · Mã hóa UTF-8.
        </p>

        <input
          ref={inputRef}
          id="upload-file-input"
          data-testid="upload-file-input"
          type="file"
          multiple
          accept=".txt,.md,text/plain,text/markdown"
          onChange={handleInputChange}
          className="sr-only"
        />

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border bg-surface px-4 py-2 text-xs font-medium text-ink transition-colors duration-150 hover:border-accent hover:text-accent sm:min-h-[38px]"
        >
          <FileText className="h-4 w-4" aria-hidden="true" />
          <span>Chọn tệp từ máy tính</span>
        </button>
      </div>

      {fileError && (
        <p
          role="alert"
          className="rounded-md border border-contradicted-border bg-contradicted-bg px-3 py-2 text-xs text-contradicted"
        >
          {fileError}
        </p>
      )}

      {files.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>
              Đã chọn <span className="font-mono font-medium text-ink">{files.length}</span> /{" "}
              {MAX_UPLOAD_FILES} tệp
            </span>
            <span className="font-mono tabular-nums">
              {formatFileSize(totalBytes)} / 4 MB
            </span>
          </div>
          <ul className="divide-y divide-border rounded-md border border-border bg-surface">
            {files.map((file, index) => (
              <li
                key={`${file.name}-${file.lastModified}-${index}`}
                className="flex items-center justify-between gap-2 px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FileText className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  <span className="truncate text-sm text-ink">{file.name}</span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-ink-muted">
                    {formatFileSize(file.size)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => removeFile(index)}
                  aria-label={`Xóa tệp ${file.name}`}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded text-ink-muted transition-colors duration-150 hover:bg-contradicted-bg hover:text-contradicted sm:h-9 sm:w-9"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

interface WebPanelProps {
  urlsText: string;
  onUrlsTextChange: (value: string) => void;
  crawlMode: CrawlMode;
  onCrawlModeChange: (mode: CrawlMode) => void;
  hasByok: boolean;
  onOpenByok: (trigger?: HTMLElement | null) => void;
}

export function WebPanel({
  urlsText,
  onUrlsTextChange,
  crawlMode,
  onCrawlModeChange,
  hasByok,
  onOpenByok,
}: WebPanelProps) {
  const urlCount = urlsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="web-urls-input" className="text-sm font-medium text-ink">
            Danh sách URL bài viết (mỗi dòng 1 địa chỉ)
          </label>
          <span
            className={`font-mono text-xs tabular-nums ${
              urlCount > MAX_WEB_URLS ? "font-semibold text-contradicted" : "text-ink-muted"
            }`}
          >
            {urlCount} / {MAX_WEB_URLS} URL
          </span>
        </div>
        <textarea
          id="web-urls-input"
          name="web_urls"
          rows={4}
          value={urlsText}
          onChange={(event) => onUrlsTextChange(event.target.value)}
          spellCheck={false}
          placeholder={"https://example.com/bai-viet-1…\nhttps://example.com/bai-viet-2…"}
          className="mt-1.5 w-full rounded-md border border-border bg-surface px-3.5 py-2.5 font-mono text-sm text-ink placeholder:text-ink-placeholder"
        />
        <p className="mt-1 text-xs text-ink-muted">
          Hỗ trợ 1–10 URL <span className="font-mono">http://</span> hoặc{" "}
          <span className="font-mono">https://</span> (≤ 2048 ký tự mỗi URL). Máy chủ tự động kiểm
          tra an toàn SSRF và tuân thủ <span className="font-mono">robots.txt</span>.
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">Phương thức thu thập nội dung</legend>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label
            className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3.5 py-3 transition-colors duration-150 ${
              crawlMode === "fetch"
                ? "border-accent bg-accent-soft"
                : "border-border bg-surface hover:bg-bg"
            }`}
          >
            <input
              type="radio"
              name="web_crawl_mode"
              value="fetch"
              checked={crawlMode === "fetch"}
              onChange={() => onCrawlModeChange("fetch")}
              className="mt-0.5 h-4 w-4 accent-accent"
            />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
                <Globe className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                Tải trực tiếp (fetch)
              </span>
              <span className="mt-0.5 block text-xs text-ink-muted">
                Trích xuất HTML tĩnh an toàn, hoạt động miễn phí ở chế độ Local.
              </span>
            </span>
          </label>

          <label
            className={`flex items-start gap-2.5 rounded-md border px-3.5 py-3 transition-colors duration-150 ${
              !hasByok
                ? "cursor-not-allowed border-border bg-bg opacity-75"
                : crawlMode === "llm"
                  ? "cursor-pointer border-accent bg-accent-soft"
                  : "cursor-pointer border-border bg-surface hover:bg-bg"
            }`}
          >
            <input
              type="radio"
              name="web_crawl_mode"
              value="llm"
              disabled={!hasByok}
              checked={hasByok && crawlMode === "llm"}
              onChange={() => onCrawlModeChange("llm")}
              className="mt-0.5 h-4 w-4 accent-accent"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">
                Trích xuất bằng LLM (BYOK)
              </span>
              <span className="mt-0.5 block text-xs text-ink-muted">
                {hasByok ? (
                  "Dùng mô hình BYOK để làm sạch nội dung bám sát câu nguồn."
                ) : (
                  <>
                    Cần cấu hình khóa BYOK trước khi bật.{" "}
                    <button
                      type="button"
                      onClick={(event) => onOpenByok(event.currentTarget)}
                      className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
                    >
                      Mở cấu hình BYOK
                    </button>
                  </>
                )}
              </span>
            </span>
          </label>
        </div>
      </fieldset>
    </div>
  );
}
