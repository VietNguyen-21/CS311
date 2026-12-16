import { AlertCircle, Ban, Play } from "lucide-react";
import { useState } from "react";
import type { BriefResult } from "../api/types.ts";
import { formatDurationMs, formatErrorMessage } from "../lib/messages.ts";
import type { PipelineRunState } from "../lib/pipelineState.ts";
import type { SessionRunRecord } from "../lib/presets.ts";
import { DEV_OPTION_BOUNDS } from "../lib/requestBuilder.ts";
import type { DevOptionsDraft, SubmitBriefPayload } from "../lib/requestBuilder.ts";
import { AdlcDashboard } from "./AdlcDashboard.tsx";
import { DevAnnotationsPanel } from "./DevAnnotationsPanel.tsx";
import { InputComposer } from "./InputComposer.tsx";
import { PipelineStepper } from "./PipelineStepper.tsx";
import { SlidingTabs } from "./SlidingTabs.tsx";
import { SplitWorkbench } from "./SplitWorkbench.tsx";

type DevSubTab = "overrides" | "inputs" | "annotations" | "trace" | "adlc";

interface DevStudioProps {
  devOptions: DevOptionsDraft;
  onDevOptionsChange: (next: DevOptionsDraft) => void;
  hasByok: boolean;
  byokModel?: string;
  runState: PipelineRunState;
  activeResult: BriefResult | null;
  sessionRuns: readonly SessionRunRecord[];
  onOpenByok: (trigger?: HTMLElement | null) => void;
  onRunWithDevInputs: (payload: SubmitBriefPayload) => void;
  onInvalidDevInputs: () => void;
  onQuickRunFollowedSources: () => void;
  onCancelRun: () => void;
  onNotify: (message: string) => void;
}

const NODE_TOGGLES: ReadonlyArray<{
  key: "verify" | "deduplicate" | "history" | "routing" | "multi_agent";
  label: string;
}> = [
  { key: "verify", label: "verify — Cổng kiểm chứng bằng chứng" },
  { key: "deduplicate", label: "deduplicate — Khử trùng lặp & xếp hạng" },
  { key: "history", label: "history — Bối cảnh thay đổi (what_changed)" },
  { key: "routing", label: "routing — Điều hướng thử lại thích ứng" },
  { key: "multi_agent", label: "multi_agent — Đa tác tử thử nghiệm" },
];

export function DevStudio({
  devOptions,
  onDevOptionsChange,
  hasByok,
  byokModel,
  runState,
  activeResult,
  sessionRuns,
  onOpenByok,
  onRunWithDevInputs,
  onInvalidDevInputs,
  onQuickRunFollowedSources,
  onCancelRun,
  onNotify,
}: DevStudioProps) {
  const [subTab, setSubTab] = useState<DevSubTab>("overrides");
  const [selectedAdlcIdx, setSelectedAdlcIdx] = useState(0);

  const isRunning = runState.phase === "running";

  const patch = (partial: Partial<DevOptionsDraft>) => {
    onDevOptionsChange({ ...devOptions, enabled: true, ...partial });
  };

  const traceRows = activeResult?.trace ?? [];
  const totalTraceMs = traceRows.reduce((sum, r) => sum + (Number(r.duration_ms) || 0), 0);
  const maxTraceMs = Math.max(1, ...traceRows.map((r) => Number(r.duration_ms) || 0));

  const redactedTraceText = activeResult
    ? [
        `run_id: "${activeResult.run_id}"`,
        `status: "${activeResult.status}" | verified: ${String(activeResult.verified)} | run_mode: "${activeResult.run_mode}"`,
        `backend: "${activeResult.backend}" | verification_backend: "${activeResult.verification_backend}"`,
        `headers.X-LLM-Api-Key: "[REDACTED]"`,
        `trace_stages (${traceRows.length}):`,
        ...traceRows.map(
          (row) =>
            `  - [${row.stage}] status=${row.status} duration_ms=${Math.round(row.duration_ms)} :: ${row.message}`,
        ),
        `total_trace_ms: ${Math.round(totalTraceMs)}`,
      ].join("\n")
    : "";

  return (
    <section
      className="view-section"
      data-testid="dev-studio-workspace"
      aria-label="Dev Studio dành riêng cho kỹ sư"
    >
      <div className="glass-surface dev-banner">
        <div>
          <div className="topbar-eyebrow">BẢNG ĐIỀU KHIỂN KỸ SƯ · TÁCH BIỆT KHỎI GIAO DIỆN NGƯỜI DÙNG</div>
          <h2 className="source-doc-title">
            VeriBrief Dev Studio — Ghi đè tham số, Gán nhãn &amp; ADLC
          </h2>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="dev-quick-run-btn"
          disabled={isRunning}
          onClick={onQuickRunFollowedSources}
        >
          <Play size={14} aria-hidden="true" />
          <span>Chạy thử nghiệm Pipeline</span>
        </button>
      </div>

      {/* Dev Studio Direct-Sliding Sub-Tabs */}
      <SlidingTabs<DevSubTab>
        ariaLabel="Các công cụ Dev Studio"
        testId="dev-studio-tabs"
        value={subTab}
        onChange={setSubTab}
        items={[
          { id: "overrides", label: "Ghi đè tham số", testId: "dev-tab-overrides" },
          { id: "inputs", label: "Đầu vào thử nghiệm", testId: "dev-tab-inputs" },
          { id: "annotations", label: "Gán nhãn nhận định", testId: "dev-tab-annotations" },
          { id: "trace", label: "Trace & Độ trễ", testId: "dev-tab-trace" },
          { id: "adlc", label: "Bảng đo ADLC", testId: "dev-tab-adlc" },
        ]}
      />

      {/* Tab 1: Pipeline Overrides (§8 options + exact DTO bounds FE-08) */}
      {subTab === "overrides" && (
        <div className="dev-grid-2" data-testid="dev-overrides-panel">
          <div className="glass-surface dev-panel">
            <div className="article-meta-row">
              <h3 className="dev-section-title">Tham số thực thi &amp; Thử nghiệm mô-đun</h3>
              <button
                type="button"
                role="switch"
                className="switch-btn"
                data-testid="dev-overrides-enabled-toggle"
                aria-checked={devOptions.enabled}
                aria-label="Bật gửi tham số ghi đè nhà phát triển"
                onClick={() =>
                  onDevOptionsChange({ ...devOptions, enabled: !devOptions.enabled })
                }
              >
                <span className="switch-track" aria-hidden="true" />
              </button>
            </div>

            <div className="dev-form-grid">
              <div className="dev-field">
                <label htmlFor="dev-backend">backend</label>
                <select
                  id="dev-backend"
                  data-testid="dev-backend-select"
                  className="glass-select"
                  value={devOptions.backend}
                  onChange={(event) =>
                    patch({ backend: event.target.value as DevOptionsDraft["backend"] })
                  }
                >
                  <option value="auto">auto</option>
                  <option value="local">local</option>
                  <option value="llm">llm</option>
                  <option value="cross_encoder">cross_encoder</option>
                  <option value="jev">jev</option>
                </select>
              </div>

              <div className="dev-field">
                <label htmlFor="dev-embedding">embedding</label>
                <select
                  id="dev-embedding"
                  data-testid="dev-embedding-select"
                  className="glass-select"
                  value={devOptions.embedding}
                  onChange={(event) =>
                    patch({ embedding: event.target.value as DevOptionsDraft["embedding"] })
                  }
                >
                  <option value="lsa">lsa</option>
                  <option value="sentence_transformer">sentence_transformer</option>
                </select>
              </div>

              <div className="dev-field">
                <label htmlFor="dev-dataset">dataset (tách biệt dữ liệu)</label>
                <select
                  id="dev-dataset"
                  data-testid="dev-dataset-select"
                  className="glass-select"
                  value={devOptions.dataset}
                  onChange={(event) =>
                    patch({ dataset: event.target.value as DevOptionsDraft["dataset"] })
                  }
                >
                  <option value="live">live</option>
                  <option value="demo">demo</option>
                </select>
              </div>

              <div className="dev-field">
                <label htmlFor="dev-as-of">as_of (UTC, loại bài có published_at &gt; as_of)</label>
                <input
                  id="dev-as-of"
                  data-testid="dev-as-of-input"
                  type="datetime-local"
                  className="glass-input"
                  value={devOptions.as_of}
                  onChange={(event) => patch({ as_of: event.target.value })}
                />
              </div>

              <div className="dev-field">
                <label htmlFor="dev-max-rounds">
                  max_rounds ({DEV_OPTION_BOUNDS.max_rounds.min}–{DEV_OPTION_BOUNDS.max_rounds.max})
                </label>
                <input
                  id="dev-max-rounds"
                  data-testid="dev-max-rounds-input"
                  type="number"
                  min={DEV_OPTION_BOUNDS.max_rounds.min}
                  max={DEV_OPTION_BOUNDS.max_rounds.max}
                  className="glass-input"
                  value={devOptions.max_rounds}
                  onChange={(event) => patch({ max_rounds: Number(event.target.value) })}
                />
              </div>

              <div className="dev-field">
                <label htmlFor="dev-candidate-k">
                  candidate_k ({DEV_OPTION_BOUNDS.candidate_k.min}–{DEV_OPTION_BOUNDS.candidate_k.max})
                </label>
                <input
                  id="dev-candidate-k"
                  data-testid="dev-candidate-k-input"
                  type="number"
                  min={DEV_OPTION_BOUNDS.candidate_k.min}
                  max={DEV_OPTION_BOUNDS.candidate_k.max}
                  className="glass-input"
                  value={devOptions.candidate_k}
                  onChange={(event) => patch({ candidate_k: Number(event.target.value) })}
                />
              </div>
            </div>

            {devOptions.enabled && !devOptions.verify && (
              <p className="warning-row" role="status">
                Khi tắt verify, nhận định không được xuất bản và chức năng xuất Markdown/JSON sẽ bị
                vô hiệu hóa (409 export_unverified).
              </p>
            )}
          </div>

          <div className="glass-surface dev-panel">
            <h3 className="dev-section-title">Bật/tắt các nút LangGraph</h3>
            <div className="toggle-list">
              {NODE_TOGGLES.map((item) => (
                <div key={item.key} className="toggle-row">
                  <span>{item.label}</span>
                  <button
                    type="button"
                    role="switch"
                    className="switch-btn"
                    data-testid={`dev-toggle-${item.key}`}
                    aria-checked={devOptions[item.key]}
                    aria-label={`Bật tắt ${item.key}`}
                    onClick={() => patch({ [item.key]: !devOptions[item.key] })}
                  >
                    <span className="switch-track" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Đầu vào thử nghiệm (Raw Paste / Upload / Web URL composer — Dev only) */}
      <div hidden={subTab !== "inputs"}>
        <InputComposer
          hasByok={hasByok}
          isRunning={isRunning}
          onOpenByok={onOpenByok}
          onSubmit={onRunWithDevInputs}
          onInvalidRequest={onInvalidDevInputs}
          onCancel={onCancelRun}
          devOptions={devOptions}
        />
      </div>

      {/* Tab 3: Claim Annotations (/api/dev/annotations) */}
      {subTab === "annotations" && (
        <DevAnnotationsPanel key={`annotations-${activeResult?.run_id ?? ""}`} result={activeResult} />
      )}

      {/* Tab 4: Trace & Latency (Real result.trace, redacted text only) */}
      {subTab === "trace" && (
        <div data-testid="dev-trace-panel">
          {!activeResult ? (
            <div className="glass-surface dev-panel">
              <h3 className="dev-section-title">Trình kiểm tra Trace &amp; Độ trễ</h3>
              <p className="feed-desc">
                Chưa có trace thực thi nào trong phiên này. Hãy chạy một lượt tổng hợp để xem độ
                trễ từng nút LangGraph và bản trace đã ẩn danh khóa API.
              </p>
            </div>
          ) : (
            <div className="dev-grid-2">
              <div className="glass-surface dev-panel">
                <h3 className="dev-section-title">
                  Biểu đồ độ trễ từng nút ({formatDurationMs(totalTraceMs) || "0 ms"})
                </h3>
                <div className="trace-table">
                  {traceRows.map((row, idx) => {
                    const pct = Math.max(
                      6,
                      Math.round(((Number(row.duration_ms) || 0) / maxTraceMs) * 100),
                    );
                    return (
                      <div key={`${row.stage}-${idx}`} className="trace-row">
                        <span translate="no">{row.stage}</span>
                        <div className="trace-bar-track">
                          <div className="trace-bar-fill" style={{ width: `${pct}%` }} />
                        </div>
                        <span style={{ textAlign: "right" }}>
                          {Math.round(row.duration_ms)} ms
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="glass-surface dev-panel">
                <h3 className="dev-section-title">Nhật ký thực thi đã ẩn danh khóa API</h3>
                <pre className="redacted-box" data-testid="dev-trace-pre">
                  {redactedTraceText}
                </pre>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 5: ADLC / SDLC Dashboard (Computed from real session runs; zero fake data) */}
      {subTab === "adlc" && (
        <AdlcDashboard
          sessionRuns={sessionRuns}
          selectedAdlcIdx={selectedAdlcIdx}
          setSelectedAdlcIdx={setSelectedAdlcIdx}
        />
      )}

      {/* Live SSE Stepper + Error / Result Preview in Dev Studio */}
      <PipelineStepper state={runState} hasByok={hasByok} byokModel={byokModel} />

      {runState.error && (
        <div role="alert" data-testid="dev-error-banner" className="status-banner error">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div>
            <strong>Không thể hoàn tất lượt chạy thử ({runState.error.code})</strong>
            <p style={{ margin: "4px 0 0" }}>
              {runState.localValidationMessage
                ?? formatErrorMessage(runState.error.code, runState.error.message)}
            </p>
          </div>
        </div>
      )}

      {runState.phase === "cancelled" && (
        <div role="status" className="status-banner neutral">
          <Ban size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <span>Đã hủy tiến trình chạy thử nghiệm theo yêu cầu.</span>
        </div>
      )}

      {activeResult && activeResult.items.length > 0 && (
        <SplitWorkbench key={activeResult.run_id} result={activeResult} onNotify={onNotify} />
      )}
    </section>
  );
}
