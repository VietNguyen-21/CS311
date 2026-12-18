import { AlertCircle, ArrowLeft, Ban, RefreshCw, ShieldCheck, Square } from "lucide-react";
import type { BriefResult } from "../api/types.ts";
import { USER_DEFAULT_ENGINE_LABEL } from "../lib/llmProviders.ts";
import { ARTICLE_IDS_STALE_MESSAGE, formatErrorMessage } from "../lib/messages.ts";
import type { PipelineRunState } from "../lib/pipelineState.ts";
import { ZeroItemsState } from "./EmptyState.tsx";
import { PipelineStepper } from "./PipelineStepper.tsx";
import { SplitWorkbench } from "./SplitWorkbench.tsx";

interface ArticleDetailViewProps {
  title: string;
  runState: PipelineRunState;
  displayedResult: BriefResult | null;
  staleSelectionError: boolean;
  canRetry: boolean;
  onBackToDiscover: () => void;
  onBackAndRefreshDiscover: () => void;
  onRetryVerify: () => void;
  onCancelRun: () => void;
  onNotify: (message: string) => void;
}

export function ArticleDetailView({
  title,
  runState,
  displayedResult,
  staleSelectionError,
  canRetry,
  onBackToDiscover,
  onBackAndRefreshDiscover,
  onRetryVerify,
  onCancelRun,
  onNotify,
}: ArticleDetailViewProps) {
  const isRunning = runState.phase === "running";

  return (
    <section
      className="view-section"
      data-testid="article-detail-view"
      aria-label="Không gian kiểm chứng chi tiết"
    >
      <div className="detail-header">
        <div className="detail-header-left">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="detail-back-btn"
            onClick={onBackToDiscover}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Quay lại Khám phá</span>
          </button>

          <h2 className="detail-title" data-testid="detail-title">
            {title}
          </h2>
        </div>

        <div className="source-tag-group">
          {isRunning ? (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              data-testid="cancel-run-btn"
              onClick={onCancelRun}
            >
              <Square size={14} aria-hidden="true" />
              <span>Hủy tiến trình</span>
            </button>
          ) : displayedResult ? (
            <span
              className={`meta-badge ${displayedResult.verified ? "verified" : "warning"}`}
              data-testid="detail-verify-status"
            >
              <ShieldCheck size={13} aria-hidden="true" />
              <span>{displayedResult.verified ? "Đã xác minh" : "Chưa kiểm chứng"}</span>
            </span>
          ) : null}
        </div>
      </div>

      <PipelineStepper state={runState} idleEngineLabel={USER_DEFAULT_ENGINE_LABEL} />

      {runState.error && (
        <div role="alert" data-testid="error-banner" className="status-banner error">
          <AlertCircle
            size={18}
            style={{ flexShrink: 0, marginTop: "2px" }}
            aria-hidden="true"
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="source-tag-group" style={{ marginBottom: "4px" }}>
              <strong>Không thể hoàn tất bản tin</strong>
              <span className="meta-badge contradicted" translate="no">
                {runState.error.code}
              </span>
              {runState.error.stage && (
                <span className="meta-badge ttl" translate="no">
                  giai đoạn: {runState.error.stage}
                </span>
              )}
            </div>
            <p style={{ margin: "0 0 10px" }}>
              {staleSelectionError
                ? ARTICLE_IDS_STALE_MESSAGE
                : (runState.localValidationMessage ??
                  formatErrorMessage(
                    runState.error.code,
                    runState.error.message,
                    false,
                    runState.error.error_kind,
                  ))}
            </p>
            <div className="source-tag-group">
              {staleSelectionError ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="detail-refresh-discover-btn"
                  onClick={onBackAndRefreshDiscover}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  <span>Quay lại &amp; làm mới Khám phá</span>
                </button>
              ) : (
                canRetry && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="detail-retry-btn"
                    onClick={onRetryVerify}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>Thử lại</span>
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {runState.phase === "cancelled" && (
        <div
          role="status"
          aria-live="polite"
          data-testid="cancelled-banner"
          className="status-banner neutral"
        >
          <Ban size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <span>
              Đã hủy tiến trình kiểm chứng theo yêu cầu. Bạn có thể thử lại hoặc quay về Khám phá để
              chọn bài viết khác.
            </span>
          </div>
          {canRetry && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="detail-retry-after-cancel-btn"
              onClick={onRetryVerify}
            >
              Thử lại
            </button>
          )}
        </div>
      )}

      {displayedResult &&
        (displayedResult.items.length === 0 ? (
          <ZeroItemsState onAdjustFilters={onBackToDiscover} />
        ) : (
          <SplitWorkbench
            key={displayedResult.run_id}
            result={displayedResult}
            onNotify={onNotify}
          />
        ))}
    </section>
  );
}
