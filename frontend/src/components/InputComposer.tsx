import { Play, Square } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import type { CrawlMode, OutputLanguage, OriginType } from "../api/types.ts";
import {
  DEFAULT_TOP_K,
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
  hasByok: boolean;
  isRunning: boolean;
  onOpenByok: (trigger?: HTMLElement | null) => void;
  onSubmit: (payload: SubmitBriefPayload) => void;
  onInvalidRequest?: () => void;
  onCancel: () => void;
  devOptions?: DevOptionsDraft;
  engineLabel: string;
}

interface ComposerDraft {
  pasteMode: "text" | "articles";
  singleText: string;
  articles: ArticleDraft[];
  files: File[];
  fileError: string | null;
  urlsText: string;
  crawlMode: CrawlMode;
  ignoreRobots: boolean;
  interestsText: string;
  excludedText: string;
  topK: number;
  days: number;
  outputLanguage: OutputLanguage;
}

const INITIAL_DRAFT: ComposerDraft = {
  pasteMode: "text",
  singleText: "",
  articles: [{ key: "art-initial", title: "", publishedAt: "", content: "" }],
  files: [],
  fileError: null,
  urlsText: "",
  crawlMode: "fetch",
  ignoreRobots: false,
  interestsText: "RAG, LLM evaluation",
  excludedText: "",
  topK: DEFAULT_TOP_K,
  days: 7,
  outputLanguage: "vi",
};

export function InputComposer({
  hasByok,
  isRunning,
  onOpenByok,
  onSubmit,
  onInvalidRequest,
  onCancel,
  devOptions,
  engineLabel,
}: InputComposerProps) {
  const [activeTab, setActiveTab] = useState<OriginType>("paste");
  const [draft, setDraft] = useState(INITIAL_DRAFT);
  const [validationError, setValidationError] = useState<string | null>(null);
  const {
    pasteMode, singleText, articles, files, fileError, urlsText, crawlMode, ignoreRobots,
    interestsText, excludedText, topK, days, outputLanguage,
  } = draft;

  const patchDraft = (patch: Partial<ComposerDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  const effectiveCrawl: CrawlMode = hasByok ? crawlMode : "fetch";

  const reportInvalidRequest = (message: string) => {
    setValidationError(message);
    onInvalidRequest?.();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isRunning) return;

    // A partially entered datetime can report an empty value while still being invalid.
    const invalid = event.currentTarget.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input:invalid, select:invalid, textarea:invalid",
    );
    if (invalid) {
      const label = invalid.labels?.[0]?.textContent?.trim();
      reportInvalidRequest(invalid instanceof HTMLInputElement && invalid.type === "datetime-local"
        ? "Vui lòng nhập đầy đủ thời gian xuất bản hoặc để trống."
        : `Vui lòng kiểm tra giá trị của trường ${label ?? "đầu vào"}.`);
      invalid.focus();
      return;
    }

    const source =
      activeTab === "paste"
        ? { tab: "paste" as const, mode: pasteMode, text: singleText, articles }
        : activeTab === "upload"
          ? { tab: "upload" as const, files }
          : {
              tab: "web" as const,
              urlsText,
              crawl: effectiveCrawl,
              respectRobots: !ignoreRobots,
            };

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
      devOptions,
    });

    if ("error" in built) {
      reportInvalidRequest(built.error);
      return;
    }

    setValidationError(null);
    onSubmit(built);
  };

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="glass-surface dev-panel"
      data-testid="dev-inputs-composer"
      aria-label="Đầu vào thử nghiệm nhà phát triển"
    >
      <div className="article-meta-row">
        <div>
          <h3 className="dev-section-title">Đầu vào thử nghiệm (Chỉ dành cho Dev — Dán / Tải tệp / URL)</h3>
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
            setActiveTab(tab);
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
          onPasteModeChange={(pasteMode) => patchDraft({ pasteMode })}
          singleText={singleText}
          onSingleTextChange={(singleText) => patchDraft({ singleText })}
          articles={articles}
          onArticlesChange={(articles) => patchDraft({ articles })}
        />
      )}

      {activeTab === "upload" && (
        <UploadPanel
          files={files}
          onFilesChange={(files) => patchDraft({ files })}
          fileError={fileError}
          onFileErrorChange={(fileError) => patchDraft({ fileError })}
        />
      )}

      {activeTab === "web" && (
        <WebPanel
          urlsText={urlsText}
          onUrlsTextChange={(urlsText) => patchDraft({ urlsText })}
          crawlMode={effectiveCrawl}
          onCrawlModeChange={(crawlMode) => patchDraft({ crawlMode })}
          ignoreRobots={ignoreRobots}
          onIgnoreRobotsChange={(ignoreRobots) => patchDraft({ ignoreRobots })}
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
            onChange={(event) => patchDraft({ interestsText: event.target.value })}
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
            onChange={(event) => patchDraft({ excludedText: event.target.value })}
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
            onChange={(event) => patchDraft({ topK: Number(event.target.value) })}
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
            onChange={(event) => patchDraft({ days: Number(event.target.value) })}
          />
        </div>

        <div className="dev-field">
          <label htmlFor="dev-lang-select">language</label>
          <select
            id="dev-lang-select"
            className="glass-select"
            value={outputLanguage}
            onChange={(event) => patchDraft({ outputLanguage: event.target.value as OutputLanguage })}
          >
            <option value="vi">vi (Tiếng Việt)</option>
            <option value="en">en (Tiếng Anh)</option>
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
            ? `Đang áp dụng ghi đè: ${[
                `backend=${devOptions.backend}`,
                `verify=${String(devOptions.verify)}`,
                `max_rounds=${devOptions.max_rounds}`,
              ].join(", ")}`
            : "Đang chạy với tùy chọn mặc định của máy chủ"}
        </span>

        <button
          type="button"
          className="btn btn-sm"
          data-testid="dev-reset-inputs-btn"
          onClick={() => {
            setDraft(INITIAL_DRAFT);
            setValidationError(null);
          }}
        >
          Đặt lại đầu vào
        </button>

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
          <div className="dev-run-action">
            <button
              type="submit"
              className="btn btn-primary"
              data-testid="dev-submit-inputs-btn"
              aria-describedby="dev-input-engine"
            >
              <Play size={15} aria-hidden="true" />
              <span>Chạy thử nghiệm với đầu vào này</span>
            </button>
            <span className="feed-domain wrap-anywhere" id="dev-input-engine" data-testid="dev-input-engine">
              Xử lý bằng {engineLabel}
            </span>
          </div>
        )}
      </div>
    </form>
  );
}
