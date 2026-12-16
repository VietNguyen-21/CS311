import { Loader2, Play, Square } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import type { CrawlMode, OutputLanguage, OriginType } from "../api/types.ts";
import {
  INITIAL_DEV_OPTIONS,
  buildBriefRequest,
  parseCommaList,
} from "../lib/requestBuilder.ts";
import type {
  ArticleDraft,
  DevOptionsDraft,
  SubmitBriefPayload,
} from "../lib/requestBuilder.ts";
import { PastePanel, UploadPanel, WebPanel } from "./ComposerInputs.tsx";
import { SlidingTabs } from "./SlidingTabs.tsx";

interface InputComposerProps {
  activeTab: OriginType;
  onTabChange: (tab: OriginType) => void;
  hasByok: boolean;
  devMode: boolean;
  isRunning: boolean;
  hasResult: boolean;
  onOpenByok: (trigger?: HTMLElement | null) => void;
  onSubmit: (payload: SubmitBriefPayload) => void;
  onCancel: () => void;
  devOptions?: DevOptionsDraft;
}

export function InputComposer({
  activeTab,
  onTabChange,
  hasByok,
  devMode,
  isRunning,
  onOpenByok,
  onSubmit,
  onCancel,
  devOptions,
}: InputComposerProps) {
  const [pasteMode, setPasteMode] = useState<"text" | "articles">("text");
  const [singleText, setSingleText] = useState("");
  const [articles, setArticles] = useState<ArticleDraft[]>([
    { key: "art-initial", title: "", publishedAt: "", content: "" },
  ]);
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [urlsText, setUrlsText] = useState("");
  const [crawlMode, setCrawlMode] = useState<CrawlMode>("fetch");

  const [interestsText, setInterestsText] = useState("RAG, LLM evaluation");
  const [excludedText, setExcludedText] = useState("");
  const [topK, setTopK] = useState(10);
  const [days, setDays] = useState(7);
  const [outputLanguage, setOutputLanguage] = useState<OutputLanguage>("vi");
  const [validationError, setValidationError] = useState<string | null>(null);

  const effectiveCrawl: CrawlMode = hasByok ? crawlMode : "fetch";

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setValidationError(null);

    const source =
      activeTab === "paste"
        ? { tab: "paste" as const, mode: pasteMode, text: singleText, articles }
        : activeTab === "upload"
          ? { tab: "upload" as const, files }
          : { tab: "web" as const, urlsText, crawl: effectiveCrawl };

    const built = buildBriefRequest({
      source,
      interests: parseCommaList(interestsText),
      excluded: parseCommaList(excludedText),
      description: "",
      contentKinds: [],
      languagesText: "",
      topK,
      days,
      outputLanguage,
      devOptions: devMode ? (devOptions ?? INITIAL_DEV_OPTIONS) : undefined,
    });

    if ("error" in built) {
      setValidationError(built.error);
      return;
    }

    onSubmit(built);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="glass-surface dev-panel"
      data-testid="dev-inputs-composer"
      aria-label="Đầu vào thử nghiệm nhà phát triển"
    >
      <div className="article-meta-row">
        <div>
          <h3 className="dev-section-title">Đầu vào thử nghiệm (Dev Only — Paste / Upload / URL)</h3>
          <p className="feed-desc">
            Kiểm thử trực tiếp pipeline với văn bản dán, tệp .txt/.md hoặc danh sách URL mà không
            ảnh hưởng tới giao diện người dùng cuối.
          </p>
        </div>

        <SlidingTabs<OriginType>
          ariaLabel="Loại đầu vào thử nghiệm"
          testId="dev-input-type-tabs"
          value={activeTab}
          onChange={(tab) => {
            onTabChange(tab);
            setValidationError(null);
          }}
          items={[
            { id: "paste", label: "Dán văn bản", testId: "dev-tab-paste" },
            { id: "upload", label: "Tải tệp (.txt/.md)", testId: "dev-tab-upload" },
            { id: "web", label: "Web URL", testId: "dev-tab-web" },
          ]}
        />
      </div>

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

      <div className="dev-form-grid" style={{ paddingTop: "12px", borderTop: "1px solid var(--hairline)" }}>
        <div className="dev-field">
          <label htmlFor="dev-interests-input">Chủ đề quan tâm (phân tách bằng dấu phẩy)</label>
          <input
            id="dev-interests-input"
            type="text"
            className="glass-input"
            value={interestsText}
            onChange={(event) => setInterestsText(event.target.value)}
            placeholder="RAG, LLM evaluation, FastAPI"
          />
        </div>

        <div className="dev-field">
          <label htmlFor="dev-excluded-input">Chủ đề loại trừ (tùy chọn)</label>
          <input
            id="dev-excluded-input"
            type="text"
            className="glass-input"
            value={excludedText}
            onChange={(event) => setExcludedText(event.target.value)}
            placeholder="crypto, quảng cáo"
          />
        </div>

        <div className="dev-field">
          <label htmlFor="dev-topk-input">top_k (1–20)</label>
          <input
            id="dev-topk-input"
            type="number"
            min={1}
            max={20}
            className="glass-input"
            value={topK}
            onChange={(event) => setTopK(Number(event.target.value))}
          />
        </div>

        <div className="dev-field">
          <label htmlFor="dev-days-input">days (1–90)</label>
          <input
            id="dev-days-input"
            type="number"
            min={1}
            max={90}
            className="glass-input"
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
          />
        </div>

        <div className="dev-field">
          <label htmlFor="dev-lang-select">language</label>
          <select
            id="dev-lang-select"
            className="glass-select"
            value={outputLanguage}
            onChange={(event) => setOutputLanguage(event.target.value as OutputLanguage)}
          >
            <option value="vi">vi (Tiếng Việt)</option>
            <option value="en">en (English)</option>
          </select>
        </div>
      </div>

      {validationError && (
        <p role="alert" data-testid="dev-input-error" className="probe-result err">
          {validationError}
        </p>
      )}

      <div className="article-meta-row">
        <span className="feed-domain">
          {devOptions?.enabled
            ? `Đang áp dụng ghi đè: backend=${devOptions.backend}, verify=${String(devOptions.verify)}, max_rounds=${devOptions.max_rounds}`
            : "Đang chạy với tùy chọn mặc định của máy chủ"}
        </span>

        {isRunning ? (
          <button
            type="button"
            className="btn btn-danger"
            data-testid="dev-cancel-run-btn"
            onClick={onCancel}
          >
            <Square size={14} aria-hidden="true" />
            <span>Hủy chạy thử</span>
          </button>
        ) : (
          <button
            type="submit"
            className="btn btn-primary"
            data-testid="dev-submit-inputs-btn"
          >
            {isRunning ? (
              <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Play size={15} aria-hidden="true" />
            )}
            <span>Chạy thử nghiệm với đầu vào này</span>
          </button>
        )}
      </div>
    </form>
  );
}
