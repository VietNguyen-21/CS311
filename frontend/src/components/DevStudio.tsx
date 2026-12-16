import { AlertCircle, Ban, Play } from "lucide-react";
import { useState } from "react";
import type { BriefResult, OriginType } from "../api/types.ts";
import { formatDurationMs, formatErrorMessage } from "../lib/messages.ts";
import type { PipelineRunState } from "../lib/pipelineState.ts";
import { computeAdlcSeries } from "../lib/presets.ts";
import type { SessionRunRecord } from "../lib/presets.ts";
import { DEV_OPTION_BOUNDS } from "../lib/requestBuilder.ts";
import type { DevOptionsDraft, SubmitBriefPayload } from "../lib/requestBuilder.ts";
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
  latestResult: BriefResult | null;
  sessionRuns: readonly SessionRunRecord[];
  onOpenByok: (trigger?: HTMLElement | null) => void;
  onRunWithDevInputs: (payload: SubmitBriefPayload) => void;
  onQuickRunFollowedSources: () => void;
  onCancelRun: () => void;
  onNotify: (message: string) => void;
}

const NODE_TOGGLES: ReadonlyArray<{
  key: "verify" | "deduplicate" | "history" | "routing" | "multi_agent";
  label: string;
}> = [
  { key: "verify", label: "node.verifier (Evidence Gate 0-based)" },
  { key: "deduplicate", label: "node.deduplicate (Cosine + BGE rank)" },
  { key: "history", label: "node.history (what_changed delta)" },
  { key: "routing", label: "node.routing (adaptive retry)" },
  { key: "multi_agent", label: "node.multi_agent (experimental)" },
];

export function DevStudio({
  devOptions,
  onDevOptionsChange,
  hasByok,
  byokModel,
  runState,
  latestResult,
  sessionRuns,
  onOpenByok,
  onRunWithDevInputs,
  onQuickRunFollowedSources,
  onCancelRun,
  onNotify,
}: DevStudioProps) {
  const [subTab, setSubTab] = useState<DevSubTab>("overrides");
  const [composerTab, setComposerTab] = useState<OriginType>("paste");
  const [selectedAdlcIdx, setSelectedAdlcIdx] = useState(0);

  const isRunning = runState.phase === "running";
  const activeResult =
    runState.phase === "completed" && runState.result ? runState.result : latestResult;

  const patch = (partial: Partial<DevOptionsDraft>) => {
    onDevOptionsChange({ ...devOptions, enabled: true, ...partial });
  };

  const adlcData = computeAdlcSeries(sessionRuns.filter((run) => run.source === "dev"));
  const safeAdlcIdx = Math.min(selectedAdlcIdx, Math.max(0, adlcData.series.length - 1));
  const selectedSeries = adlcData.series[safeAdlcIdx] ?? null;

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
          <div className="topbar-eyebrow">ENGINEERING CONSOLE · SEPARATED FROM USER WORKSPACE</div>
          <h2 className="source-doc-title">
            VeriBrief Dev Studio — Pipeline Overrides, Annotations &amp; ADLC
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
          { id: "overrides", label: "Pipeline Overrides", testId: "dev-tab-overrides" },
          { id: "inputs", label: "Đầu vào thử nghiệm", testId: "dev-tab-inputs" },
          { id: "annotations", label: "Claim Annotations", testId: "dev-tab-annotations" },
          { id: "trace", label: "Trace & Latency", testId: "dev-tab-trace" },
          { id: "adlc", label: "ADLC Dashboard", testId: "dev-tab-adlc" },
        ]}
      />

      {/* Tab 1: Pipeline Overrides (§8 options + exact DTO bounds FE-08) */}
      {subTab === "overrides" && (
        <div className="dev-grid-2" data-testid="dev-overrides-panel">
          <div className="glass-surface dev-panel">
            <div className="article-meta-row">
              <h3 className="dev-section-title">Runtime &amp; Ablation Parameters</h3>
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
                <label htmlFor="dev-dataset">dataset (isolated)</label>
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
                <label htmlFor="dev-as-of">as_of (UTC, exclude published_at &gt; as_of)</label>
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
            <h3 className="dev-section-title">LangGraph Node Toggles</h3>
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
      {subTab === "inputs" && (
        <InputComposer
          activeTab={composerTab}
          onTabChange={setComposerTab}
          hasByok={hasByok}
          devMode
          isRunning={isRunning}
          hasResult={activeResult !== null}
          onOpenByok={onOpenByok}
          onSubmit={onRunWithDevInputs}
          onCancel={onCancelRun}
          devOptions={devOptions}
        />
      )}

      {/* Tab 3: Claim Annotations (/api/dev/annotations) */}
      {subTab === "annotations" && <DevAnnotationsPanel result={activeResult} />}

      {/* Tab 4: Trace & Latency (Real result.trace, redacted text only) */}
      {subTab === "trace" && (
        <div data-testid="dev-trace-panel">
          {!activeResult ? (
            <div className="glass-surface dev-panel">
              <h3 className="dev-section-title">Trace &amp; Latency Inspector</h3>
              <p className="feed-desc">
                Chưa có trace thực thi nào trong phiên này. Hãy chạy một lượt tổng hợp để xem độ
                trễ từng nút LangGraph và bản trace đã ẩn danh khóa API.
              </p>
            </div>
          ) : (
            <div className="dev-grid-2">
              <div className="glass-surface dev-panel">
                <h3 className="dev-section-title">
                  Node Latency Waterfall ({formatDurationMs(totalTraceMs) || "0 ms"})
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
                <h3 className="dev-section-title">Redacted Execution Trace</h3>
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
        <div
          data-testid="dev-adlc-panel"
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          {adlcData.series.length === 0 ? (
            <div className="glass-surface dev-panel" data-testid="dev-adlc-empty">
              <h3 className="dev-section-title">ADLC / SDLC Evaluation Dashboard</h3>
              <p className="feed-desc">
                Chưa có dữ liệu chạy thực tế trong phiên này. Biểu đồ tỉ lệ nhận định được xác minh
                (supported) so với mâu thuẫn (contradicted) và độ trễ trung bình sẽ tự động cập
                nhật ngay khi bạn hoàn tất ít nhất 1 lượt chạy. Cấu trúc dữ liệu tuân theo hợp đồng{" "}
                <span style={{ fontFamily: "var(--font-mono)" }}>/api/metrics/adlc</span> cho Giai
                đoạn 6.
              </p>
            </div>
          ) : (
            <>
              {selectedSeries && (
                <div className="glass-surface dev-panel">
                  <div className="article-meta-row">
                    <h3 className="dev-section-title">
                      Cấu hình: {selectedSeries.version} ({selectedSeries.runs} lượt chạy)
                    </h3>
                    <div className="version-pills">
                      {adlcData.series.map((point, idx) => (
                        <button
                          key={point.version}
                          type="button"
                          className={`btn btn-sm${idx === safeAdlcIdx ? " btn-primary" : ""}`}
                          onClick={() => setSelectedAdlcIdx(idx)}
                        >
                          {point.version}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="source-tag-group">
                    <span className="meta-badge verified">
                      Supported: {selectedSeries.supported} (
                      {Math.round(selectedSeries.supported_ratio * 100)}%)
                    </span>
                    <span className="meta-badge contradicted">
                      Contradicted: {selectedSeries.contradicted}
                    </span>
                    <span className="meta-badge ttl">
                      Avg Latency: {selectedSeries.avg_latency_ms} ms
                    </span>
                  </div>
                </div>
              )}

              <div className="dev-grid-2">
                <div className="glass-surface dev-panel">
                  <h3 className="dev-section-title">Supported vs Contradicted Ratio (%)</h3>
                  <div className="chart-legend">
                    <span>
                      <span className="legend-dot" style={{ background: "#34D399" }} />
                      Supported
                    </span>
                    <span>
                      <span className="legend-dot" style={{ background: "#FB7185" }} />
                      Contradicted
                    </span>
                  </div>
                  <div className="chart-svg-wrap">
                    <svg
                      viewBox="0 0 540 210"
                      width="100%"
                      height="210"
                      role="img"
                      aria-label="Tỉ lệ nhận định được xác minh và mâu thuẫn trong phiên"
                    >
                      {[0, 25, 50, 75, 100].map((tick) => {
                        const y = 175 - tick * 1.45;
                        return (
                          <g key={tick}>
                            <line
                              x1={42}
                              y1={y}
                              x2={520}
                              y2={y}
                              stroke="rgba(148,163,184,0.16)"
                              strokeWidth={1}
                            />
                            <text
                              x={34}
                              y={y + 4}
                              textAnchor="end"
                              fill="#94A3B8"
                              fontSize={10}
                              fontFamily="IBM Plex Mono, monospace"
                            >
                              {tick}%
                            </text>
                          </g>
                        );
                      })}
                      {adlcData.series.map((point, idx) => {
                        const spacing = Math.min(110, 440 / Math.max(1, adlcData.series.length));
                        const bx = 66 + idx * spacing;
                        const total = point.supported + point.contradicted;
                        const supPct = total > 0 ? (point.supported / total) * 100 : 0;
                        const conPct = total > 0 ? (point.contradicted / total) * 100 : 0;
                        const supH = supPct * 1.45;
                        const conH = conPct * 1.45;
                        const isSel = idx === safeAdlcIdx;
                        return (
                          <g
                            key={point.version}
                            style={{ cursor: "pointer" }}
                            onClick={() => setSelectedAdlcIdx(idx)}
                          >
                            {isSel && (
                              <rect
                                x={bx - 8}
                                y={20}
                                width={64}
                                height={162}
                                rx={8}
                                fill="rgba(129,140,248,0.12)"
                                stroke="rgba(129,140,248,0.35)"
                              />
                            )}
                            <rect
                              x={bx}
                              y={175 - supH}
                              width={22}
                              height={Math.max(2, supH)}
                              rx={5}
                              fill="#34D399"
                            />
                            <rect
                              x={bx + 26}
                              y={175 - conH}
                              width={22}
                              height={Math.max(2, conH)}
                              rx={5}
                              fill="#FB7185"
                            />
                            <text
                              x={bx + 24}
                              y={196}
                              textAnchor="middle"
                              fill={isSel ? "#E0E7FF" : "#94A3B8"}
                              fontSize={10}
                              fontFamily="IBM Plex Mono, monospace"
                            >
                              {point.version.slice(0, 14)}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                </div>

                <div className="glass-surface dev-panel">
                  <h3 className="dev-section-title">Average Latency Across Runs (ms)</h3>
                  <div className="chart-legend">
                    <span>
                      <span className="legend-dot" style={{ background: "#818CF8" }} />
                      Mean pipeline latency (ms)
                    </span>
                  </div>
                  <div className="chart-svg-wrap">
                    {(() => {
                      const maxLat = Math.max(
                        100,
                        ...adlcData.series.map((p) => p.avg_latency_ms),
                      );
                      const ceilLat = Math.ceil(maxLat / 100) * 100;
                      const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(ceilLat * f));
                      const pts = adlcData.series.map((p, idx) => {
                        const spacing = Math.min(110, 420 / Math.max(1, adlcData.series.length));
                        const x = 86 + idx * spacing;
                        const y = 175 - (p.avg_latency_ms / ceilLat) * 140;
                        return { x, y, point: p, idx };
                      });
                      return (
                        <svg
                          viewBox="0 0 540 210"
                          width="100%"
                          height="210"
                          role="img"
                          aria-label="Độ trễ trung bình qua các lượt chạy trong phiên"
                        >
                          {ticks.map((tick) => {
                            const y = 175 - (tick / ceilLat) * 140;
                            return (
                              <g key={tick}>
                                <line
                                  x1={52}
                                  y1={y}
                                  x2={520}
                                  y2={y}
                                  stroke="rgba(148,163,184,0.16)"
                                  strokeWidth={1}
                                />
                                <text
                                  x={44}
                                  y={y + 4}
                                  textAnchor="end"
                                  fill="#94A3B8"
                                  fontSize={10}
                                  fontFamily="IBM Plex Mono, monospace"
                                >
                                  {tick}ms
                                </text>
                              </g>
                            );
                          })}
                          {pts.length > 1 && (
                            <polyline
                              points={pts.map((p) => `${p.x},${p.y}`).join(" ")}
                              fill="none"
                              stroke="#818CF8"
                              strokeWidth={2.5}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          )}
                          {pts.map(({ x, y, point, idx }) => {
                            const isSel = idx === safeAdlcIdx;
                            return (
                              <g
                                key={point.version}
                                style={{ cursor: "pointer" }}
                                onClick={() => setSelectedAdlcIdx(idx)}
                              >
                                <circle
                                  cx={x}
                                  cy={y}
                                  r={isSel ? 7 : 5}
                                  fill={isSel ? "#34D399" : "#818CF8"}
                                  stroke="#0A0B10"
                                  strokeWidth={2}
                                />
                                <text
                                  x={x}
                                  y={y - 12}
                                  textAnchor="middle"
                                  fill="#F1F5F9"
                                  fontSize={10.5}
                                  fontFamily="IBM Plex Mono, monospace"
                                >
                                  {point.avg_latency_ms}ms
                                </text>
                                <text
                                  x={x}
                                  y={196}
                                  textAnchor="middle"
                                  fill={isSel ? "#E0E7FF" : "#94A3B8"}
                                  fontSize={10}
                                  fontFamily="IBM Plex Mono, monospace"
                                >
                                  {point.version.slice(0, 14)}
                                </text>
                              </g>
                            );
                          })}
                        </svg>
                      );
                    })()}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Live SSE Stepper + Error / Result Preview in Dev Studio */}
      <PipelineStepper state={runState} hasByok={hasByok} byokModel={byokModel} />

      {runState.error && (
        <div role="alert" data-testid="dev-error-banner" className="status-banner error">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div>
            <strong>Không thể hoàn tất lượt chạy thử ({runState.error.code})</strong>
            <p style={{ margin: "4px 0 0" }}>
              {formatErrorMessage(runState.error.code, runState.error.message)}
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
        <SplitWorkbench result={activeResult} onNotify={onNotify} />
      )}
    </section>
  );
}
