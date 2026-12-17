import { FileText, Globe, Plus, Trash2, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import type { ChangeEvent, DragEvent } from "react";
import { MAX_SINGLE_FILE_BYTES } from "../api/client.ts";
import type { CrawlMode } from "../api/types.ts";
import { formatCount, formatFileSize } from "../lib/messages.ts";
import {
  MAX_PASTE_ARTICLES,
  MAX_PASTE_TEXT_CHARS,
  MAX_UPLOAD_FILES,
  MAX_WEB_URLS,
} from "../lib/requestBuilder.ts";
import type { ArticleDraft } from "../lib/requestBuilder.ts";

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
    if (articles.length >= MAX_PASTE_ARTICLES) return;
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
    if (articles.length <= 1) return;
    onArticlesChange(articles.filter((_, idx) => idx !== index));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <div className="article-meta-row">
        <div role="radiogroup" aria-label="Kiểu dán văn bản" className="source-tag-group">
          <button
            type="button"
            role="radio"
            aria-checked={pasteMode === "text"}
            data-testid="paste-mode-text"
            className={`btn btn-sm${pasteMode === "text" ? " btn-primary" : ""}`}
            onClick={() => onPasteModeChange("text")}
          >
            Một văn bản dài
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={pasteMode === "articles"}
            data-testid="paste-mode-articles"
            className={`btn btn-sm${pasteMode === "articles" ? " btn-primary" : ""}`}
            onClick={() => onPasteModeChange("articles")}
          >
            Danh sách bài viết ({articles.length}/{MAX_PASTE_ARTICLES})
          </button>
        </div>

        <span className="feed-domain">
          Tối thiểu 30 ký tự mỗi mục (content_too_short nếu ngắn hơn)
        </span>
      </div>

      {pasteMode === "text" ? (
        <div className="dev-field">
          <div className="article-meta-row">
            <label htmlFor="paste-single-text">Nội dung văn bản nguồn</label>
            <span className="feed-domain">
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
            className="glass-textarea"
          />
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          {articles.map((article, index) => (
            <fieldset
              key={article.key}
              className="glass-subtle"
              style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <div className="article-meta-row">
                <legend className="feed-domain" style={{ margin: 0 }}>
                  Bài viết #{index + 1}
                </legend>
                {articles.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label={`Xóa bài viết số ${index + 1}`}
                    onClick={() => removeArticle(index)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Xóa</span>
                  </button>
                )}
              </div>

              <div className="dev-form-grid">
                <div className="dev-field">
                  <label htmlFor={`article-title-${article.key}`}>
                    Tiêu đề (tùy chọn, ≤ 300)
                  </label>
                  <input
                    id={`article-title-${article.key}`}
                    name={`article_title_${index}`}
                    type="text"
                    maxLength={300}
                    value={article.title}
                    onChange={(event) => updateArticle(index, { title: event.target.value })}
                    placeholder="Ví dụ: Đánh giá độ trung thực RAG 2026…"
                    className="glass-input"
                  />
                </div>
                <div className="dev-field">
                  <label htmlFor={`article-date-${article.key}`}>
                    Thời gian xuất bản (tùy chọn, đổi sang UTC)
                  </label>
                  <input
                    id={`article-date-${article.key}`}
                    name={`article_date_${index}`}
                    type="datetime-local"
                    value={article.publishedAt}
                    onChange={(event) => updateArticle(index, { publishedAt: event.target.value })}
                    className="glass-input"
                  />
                </div>
              </div>

              <div className="dev-field">
                <label htmlFor={`article-content-${article.key}`}>Nội dung *</label>
                <textarea
                  id={`article-content-${article.key}`}
                  name={`article_content_${index}`}
                  rows={3}
                  maxLength={MAX_PASTE_TEXT_CHARS}
                  value={article.content}
                  onChange={(event) => updateArticle(index, { content: event.target.value })}
                  placeholder="Nhập tối thiểu 30 ký tự nội dung bài viết…"
                  className="glass-textarea"
                />
              </div>
            </fieldset>
          ))}

          {articles.length < MAX_PASTE_ARTICLES && (
            <div>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="add-article-btn"
                onClick={addArticle}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Thêm bài viết</span>
              </button>
            </div>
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
    if (candidates.length === 0) return;

    const errors: string[] = [];
    const accepted: File[] = [...files];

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
      accepted.push(file);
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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <div
        className={`dev-dropzone${dragging ? " dragging" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <Upload size={22} aria-hidden="true" />
        <div style={{ fontWeight: 600, fontSize: "14px" }}>
          Kéo thả tệp .txt hoặc .md vào đây
        </div>
        <div className="feed-domain">
          Tối đa {MAX_UPLOAD_FILES} tệp · ≤ 1 MB mỗi tệp · ≤ 4 MB toàn yêu cầu · UTF-8
        </div>

        {/* FE-17: Named input excluded from redundant Tab order; visible button triggers picker */}
        <input
          ref={inputRef}
          id="upload-file-input"
          data-testid="upload-file-input"
          type="file"
          multiple
          accept=".txt,.md,text/plain,text/markdown"
          onChange={handleInputChange}
          aria-label="Tệp .txt hoặc .md"
          tabIndex={-1}
          style={{
            position: "absolute",
            width: "1px",
            height: "1px",
            overflow: "hidden",
            clip: "rect(0, 0, 0, 0)",
          }}
        />

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => inputRef.current?.click()}
        >
          <FileText size={14} aria-hidden="true" />
          <span>Chọn tệp từ máy tính</span>
        </button>
      </div>

      {fileError && (
        <p role="alert" className="probe-result err">
          {fileError}
        </p>
      )}

      {files.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div className="article-meta-row">
            <span className="feed-domain">
              Đã chọn {files.length}/{MAX_UPLOAD_FILES} tệp
            </span>
            <span className="feed-domain">{formatFileSize(totalBytes)}</span>
          </div>
          {files.map((file, index) => (
            <div
              key={`${file.name}-${file.lastModified}-${index}`}
              className="toggle-row"
            >
              <span className="wrap-anywhere">
                {file.name} ({formatFileSize(file.size)})
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`Xóa tệp ${file.name}`}
                onClick={() => {
                  onFilesChange(files.filter((_, idx) => idx !== index));
                  onFileErrorChange(null);
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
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
  ignoreRobots: boolean;
  onIgnoreRobotsChange: (value: boolean) => void;
  hasByok: boolean;
  onOpenByok: (trigger?: HTMLElement | null) => void;
}

export function WebPanel({
  urlsText,
  onUrlsTextChange,
  crawlMode,
  onCrawlModeChange,
  ignoreRobots,
  onIgnoreRobotsChange,
  hasByok,
  onOpenByok,
}: WebPanelProps) {
  const urlCount = urlsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <div className="dev-field">
        <div className="article-meta-row">
          <label htmlFor="web-urls-input">Danh sách URL bài viết (mỗi dòng 1 địa chỉ)</label>
          <span className="feed-domain">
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
          placeholder={"https://example.com/bai-viet-1\nhttps://example.com/bai-viet-2"}
          className="glass-textarea"
          style={{ fontFamily: "var(--font-mono)" }}
        />
        <span className="feed-domain">
          Hỗ trợ 1–10 URL http(s) (≤ 2048 ký tự). SafeFetcher kiểm tra SSRF &amp; robots.txt.
        </span>
      </div>

      <fieldset style={{ border: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "10px" }}>
        <legend className="field-label">Phương thức thu thập nội dung</legend>
        <div className="dev-crawl-grid">
          <label className={`dev-crawl-option${crawlMode === "fetch" ? " selected" : ""}`}>
            <input
              type="radio"
              name="web_crawl_mode"
              value="fetch"
              checked={crawlMode === "fetch"}
              onChange={() => onCrawlModeChange("fetch")}
            />
            <span>
              <strong style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "13px" }}>
                <Globe size={13} aria-hidden="true" />
                Tải trực tiếp (fetch)
              </strong>
              <span className="feed-desc">Trích xuất HTML tĩnh an toàn, hoạt động ở chế độ Local.</span>
            </span>
          </label>

          <label
            className={`dev-crawl-option${
              !hasByok ? " disabled" : crawlMode === "llm" ? " selected" : ""
            }`}
          >
            <input
              type="radio"
              name="web_crawl_mode"
              value="llm"
              disabled={!hasByok}
              checked={hasByok && crawlMode === "llm"}
              onChange={() => onCrawlModeChange("llm")}
            />
            <span>
              <strong style={{ display: "block", fontSize: "13px" }}>
                Trích xuất bằng LLM (BYOK)
              </strong>
              <span className="feed-desc">
                {hasByok
                  ? "Dùng mô hình BYOK để trích xuất bài viết bám sát câu nguồn."
                  : "Cần cấu hình khóa BYOK trước khi bật."}
              </span>
            </span>
          </label>
        </div>

        {/* FE-18: Keep enabled opener button outside dimmed disabled radio label */}
        {!hasByok && (
          <div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={(event) => onOpenByok(event.currentTarget)}
            >
              Mở cấu hình BYOK
            </button>
          </div>
        )}
      </fieldset>

      <div className="dev-robots-option">
        <label className="dev-robots-label" htmlFor="web-ignore-robots">
          <input
            id="web-ignore-robots"
            data-testid="web-ignore-robots-checkbox"
            type="checkbox"
            checked={ignoreRobots}
            onChange={(event) => onIgnoreRobotsChange(event.target.checked)}
            aria-describedby="web-ignore-robots-helper"
          />
          <span>Bỏ qua robots.txt cho các URL tôi chọn</span>
        </label>
        <span id="web-ignore-robots-helper" className="dev-field-helper">
          Chỉ áp dụng cho danh sách URL nhập ở trên (không áp dụng cho nguồn theo dõi). Lớp bảo vệ
          chống SSRF (chặn địa chỉ nội bộ) vẫn luôn bật.
        </span>
      </div>
    </div>
  );
}
