import { AlertCircle, Ban, KeyRound, Play } from "lucide-react";
import { useState } from "react";
import type { RefObject } from "react";
import type { BriefResult, HealthLlm, ServerLlmProvider } from "../api/types.ts";
import {
  PROVIDER_LABELS,
  SERVER_PROVIDER_OPTIONS,
  formatServerDefaultHelper,
  getModelPresetsForSelection,
  getUnconfiguredRemoteProviders,
  isModelInputDisabled,
  isServerProviderConfigured,
  modelIdForLabel,
  validateModelId,
} from "../lib/llmProviders.ts";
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
import { StorageStatusPanel } from "./StorageStatusPanel.tsx";

type DevSubTab = "overrides" | "inputs" | "annotations" | "trace" | "adlc" | "storage";

interface DevStudioProps {
  accessToken?: string | null;
  devOptions: DevOptionsDraft;
  onDevOptionsChange: (next: DevOptionsDraft) => void;
  healthLlm?: HealthLlm;
  hasByok: boolean;
  quickEngineLabel: string;
  quickEngineUnavailable: boolean;
  inputEngineLabel: string;
  inputOptions: DevOptionsDraft;
  runState: PipelineRunState;
  activeResult: BriefResult | null;
  sessionRuns: readonly SessionRunRecord[];
  byokTriggerRef: RefObject<HTMLButtonElement | null>;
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
  accessToken,
  devOptions,
  onDevOptionsChange,
  healthLlm,
  hasByok,
  quickEngineLabel,
  quickEngineUnavailable,
  inputEngineLabel,
  inputOptions,
  runState,
  activeResult,
  sessionRuns,
  byokTriggerRef,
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

  const modelDisabled = isModelInputDisabled(devOptions.provider, healthLlm, hasByok);
  const modelPresets = getModelPresetsForSelection(devOptions.provider, healthLlm);
  const modelValidationError = !modelDisabled ? validateModelId(devOptions.model) : null;
  const unconfiguredProviders = getUnconfiguredRemoteProviders(healthLlm);
  const defaultHelperText = formatServerDefaultHelper(healthLlm);

  const handleProviderChange = (nextProvider: "" | ServerLlmProvider) => {
    patch({
      provider: nextProvider,
      model: nextProvider === devOptions.provider ? devOptions.model : "",
    });
  };

  const modelPlaceholder =
    devOptions.provider === "local" || (devOptions.provider === "" && healthLlm?.default_provider === "local")
      ? "Không áp dụng cho Local"
      : modelPresets[0] || modelIdForLabel(healthLlm?.default_model) || "Mặc định của nhà cung cấp";

  const modelHelperText = hasByok
    ? "Đang vô hiệu hóa do BYOK đang bật."
    : devOptions.provider === "local" || (devOptions.provider === "" && healthLlm?.default_provider === "local")
      ? "Chế độ Local không sử dụng Model ID."
      : "Để trống để dùng mô hình mặc định; chấp nhận A-Z, 0-9 và . _ : / - (1–100 ký tự).";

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
            `  - [${row.stage}] status=${row.status} duration_ms=${Math.round(row.duration_ms)}${row.code ? ` code=${row.code}` : ""}${row.error_kind ? ` error_kind=${row.error_kind}` : ""} :: ${row.message}`,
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
        <div className="dev-run-action">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="dev-quick-run-btn"
            aria-describedby="dev-quick-engine"
            disabled={isRunning}
            onClick={onQuickRunFollowedSources}
          >
            <Play size={14} aria-hidden="true" />
            <span>Chạy thử nghiệm Pipeline</span>
          </button>
          <span className="feed-domain wrap-anywhere" id="dev-quick-engine" data-testid="dev-quick-engine">
            Xử lý bằng {quickEngineLabel}
          </span>
        </div>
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
          { id: "storage", label: "Supabase & Kho dữ liệu", testId: "dev-tab-storage" },
        ]}
      />

      {/* Tab 1: Pipeline Overrides (§8 options + exact DTO bounds FE-08 + Server Provider/Model + BYOK) */}
      {subTab === "overrides" && (
        <div className="dev-overrides-stack" data-testid="dev-overrides-panel">
          <div className="glass-surface dev-panel">
            <div className="article-meta-row">
              <div>
                <h3 className="dev-section-title">Nhà cung cấp AI máy chủ &amp; Mô hình</h3>
                <p className="feed-desc" data-testid="dev-provider-helper">
                  {defaultHelperText}
                  {unconfiguredProviders.length > 0 && (
                    <>
                      {" "}
                      Chưa cấu hình khóa trên máy chủ:{" "}
                      {unconfiguredProviders.map((p) => PROVIDER_LABELS[p]).join(", ")}.
                    </>
                  )}
                </p>
              </div>
              <button
                ref={byokTriggerRef}
                type="button"
                className={`btn btn-sm dev-byok-btn${hasByok ? " is-active" : ""}`}
                data-testid="dev-byok-btn"
                onClick={(event) => onOpenByok(event.currentTarget)}
              >
                <KeyRound size={14} aria-hidden="true" />
                <span>
                  {hasByok
                    ? `${quickEngineLabel} (thử nghiệm)`
                    : "BYOK (thử nghiệm)"}
                </span>
              </button>
            </div>

            {hasByok && (
              <p className="dev-info-note" role="status" data-testid="dev-byok-active-note">
                Đang bật khóa BYOK trong bộ nhớ RAM của phiên này. Tùy chọn Server Provider và Model
                ID tạm thời bị vô hiệu hóa vì máy chủ không chấp nhận dùng đồng thời.
              </p>
            )}

            {quickEngineUnavailable && (
              <p className="warning-row" role="status" data-testid="dev-default-unavailable-warning">
                Mặc định máy chủ: Chưa cấu hình (DEFAULT_LLM_PROVIDER không khả dụng). Hãy chọn một
                nhà cung cấp đã cấu hình hoặc Local để chạy thử nghiệm.
              </p>
            )}

            <div className="dev-form-grid">
              <div className="dev-field">
                <label htmlFor="dev-provider-select">Server Provider</label>
                <select
                  id="dev-provider-select"
                  data-testid="dev-provider-select"
                  className="glass-select"
                  disabled={hasByok}
                  value={devOptions.provider}
                  onChange={(event) =>
                    handleProviderChange(event.target.value as "" | ServerLlmProvider)
                  }
                >
                  <option value="">Mặc định server</option>
                  {SERVER_PROVIDER_OPTIONS.map((opt) => {
                    const available = isServerProviderConfigured(opt.value, healthLlm);
                    return (
                      <option key={opt.value} value={opt.value} disabled={!available}>
                        {available
                          ? opt.label
                          : `${opt.label} (chưa cấu hình trên máy chủ)`}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="dev-field">
                <label htmlFor="dev-model-input">Model ID</label>
                <input
                  id="dev-model-input"
                  data-testid="dev-model-input"
                  type="text"
                  className="glass-input"
                  disabled={modelDisabled}
                  value={modelDisabled ? "" : devOptions.model}
                  onChange={(event) => patch({ model: event.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={modelPlaceholder}
                  aria-invalid={Boolean(modelValidationError)}
                  aria-describedby={modelValidationError ? "dev-model-error" : "dev-model-helper"}
                />
                {modelValidationError ? (
                  <span
                    id="dev-model-error"
                    role="alert"
                    data-testid="dev-model-error"
                    className="dev-field-error"
                  >
                    {modelValidationError}
                  </span>
                ) : (
                  <span id="dev-model-helper" className="dev-field-helper">
                    {modelHelperText}
                  </span>
                )}
                {modelPresets.length > 0 && (
                  <div
                    className="dev-preset-row"
                    data-testid="dev-model-presets"
                    role="group"
                    aria-label="Gợi ý Model ID"
                  >
                    {modelPresets.map((preset) => {
                      const active = !modelDisabled && devOptions.model.trim() === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          className={`dev-preset-pill${active ? " active" : ""}`}
                          data-testid={`dev-model-preset-${preset}`}
                          disabled={modelDisabled}
                          aria-pressed={active}
                          onClick={() => patch({ model: preset })}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="dev-grid-2">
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
          devOptions={inputOptions}
          engineLabel={inputEngineLabel}
        />
      </div>

      {/* Tab 3: Claim Annotations (/api/dev/annotations) */}
      {subTab === "annotations" && (
        <DevAnnotationsPanel key={`annotations-${activeResult?.run_id ?? ""}`}
          result={activeResult} accessToken={accessToken} />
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
          accessToken={accessToken}
          sessionRuns={sessionRuns}
          selectedAdlcIdx={selectedAdlcIdx}
          setSelectedAdlcIdx={setSelectedAdlcIdx}
        />
      )}

      {/* Tab 6: Supabase & Corpus Storage Diagnostics */}
      {subTab === "storage" && <StorageStatusPanel />}

      {/* Live SSE Stepper + Error / Result Preview in Dev Studio */}
      <PipelineStepper
        state={runState}
        idleEngineLabel={subTab === "inputs" ? inputEngineLabel : quickEngineLabel}
      />

      {runState.error && (
        <div role="alert" data-testid="dev-error-banner" className="status-banner error">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div>
            <div className="source-tag-group" style={{ marginBottom: "4px" }}>
              <strong>Không thể hoàn tất lượt chạy thử ({runState.error.code})</strong>
              {runState.error.error_kind && (
                <span
                  className="meta-badge contradicted"
                  data-testid="dev-error-kind"
                  translate="no"
                >
                  error_kind: {runState.error.error_kind}
                </span>
              )}
              {runState.error.stage && (
                <span className="meta-badge ttl" translate="no">
                  giai đoạn: {runState.error.stage}
                </span>
              )}
            </div>
            <p style={{ margin: 0 }}>
              {runState.localValidationMessage
                ?? formatErrorMessage(
                  runState.error.code,
                  runState.error.message,
                  runState.submittedByok || runState.error.code === "byok_required",
                  runState.error.error_kind,
                )}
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
