import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, getAdlcMetrics } from "../api/client.ts";
import { isAbortError } from "../api/sse.ts";
import type { AdlcGroupBy, AdlcMetricPoint } from "../api/types.ts";
import { formatErrorMessage } from "../lib/messages.ts";
import { computeAdlcSeries } from "../lib/presets.ts";
import type { SessionRunRecord } from "../lib/presets.ts";

type AdlcWindowDays = 7 | 30 | 90;

interface ServerAdlcState {
  status: "loading" | "ready" | "error";
  series: AdlcMetricPoint[];
  error: string | null;
}

function buildWindowRange(days: AdlcWindowDays): { from: string; to: string } {
  const now = new Date();
  const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return {
    from: start.toISOString(),
    to: now.toISOString(),
  };
}

function formatLatencyLabel(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "Chưa có";
  return `${Math.round(ms)} ms`;
}

function formatPct(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.round(Math.min(1, ratio) * 100);
}

interface LatencyChartPoint {
  version: string;
  avg: number | null;
  p95: number | null;
}

function chartLayout(points: ReadonlyArray<{ version: string }>) {
  // The axis labels are 10px monospace. Leave room for the full label and the paired bars.
  const spacing = points.reduce((width, point) => Math.max(width, point.version.length * 6 + 18), 88);
  const width = Math.max(540, 72 + points.length * spacing);
  return { spacing, width, minWidth: width > 540 ? width : undefined };
}

function SupportedContradictedChart({
  points,
  selectedIdx,
  ariaLabel,
}: {
  points: ReadonlyArray<{ version: string; supPct: number; conPct: number }>;
  selectedIdx: number;
  ariaLabel: string;
}) {
  const { spacing, width, minWidth } = chartLayout(points);
  return (
    <div className="glass-surface dev-panel">
      <h3 className="dev-section-title">Tỉ lệ nhận định được hỗ trợ và mâu thuẫn (%)</h3>
      <div className="chart-legend">
        <span>
          <span className="legend-dot" style={{ background: "#34D399" }} />
          Được hỗ trợ (supported)
        </span>
        <span>
          <span className="legend-dot" style={{ background: "#FB7185" }} />
          Mâu thuẫn (contradicted)
        </span>
      </div>
      <div className="chart-svg-wrap" tabIndex={minWidth ? 0 : undefined} aria-label={ariaLabel} role="region">
        <svg viewBox={`0 0 ${width} 210`} style={{ minWidth }} width="100%" height="210" role="img" aria-label={ariaLabel}>
          {[0, 25, 50, 75, 100].map((tick) => {
            const y = 175 - tick * 1.45;
            return (
              <g key={tick}>
                <line
                  x1={42}
                  y1={y}
                  x2={width - 20}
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
          {points.map((point, idx) => {
            const bx = 52 + (idx + 0.5) * spacing - 24;
            const supH = point.supPct * 1.45;
            const conH = point.conPct * 1.45;
            const isSel = idx === selectedIdx;
            return (
              <g key={point.version}>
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
                  {point.version}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function LatencyChart({
  points,
  selectedIdx,
  showP95,
  ariaLabel,
}: {
  points: readonly LatencyChartPoint[];
  selectedIdx: number;
  showP95: boolean;
  ariaLabel: string;
}) {
  const numericValues = points.flatMap((p) => [
    ...(p.avg !== null ? [p.avg] : []),
    ...(showP95 && p.p95 !== null ? [p.p95] : []),
  ]);
  const maxLat = Math.max(100, ...numericValues);
  const ceilLat = Math.ceil(maxLat / 100) * 100;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(ceilLat * f));
  const { spacing, width, minWidth } = chartLayout(points);
  const mapped = points.map((p, idx) => {
    const x = 52 + (idx + 0.5) * spacing;
    return {
      x,
      avgY: p.avg !== null ? 175 - (p.avg / ceilLat) * 140 : null,
      p95Y: showP95 && p.p95 !== null ? 175 - (p.p95 / ceilLat) * 140 : null,
      point: p,
      idx,
    };
  });
  const avgLinePts = mapped.filter((m): m is typeof m & { avgY: number } => m.avgY !== null);
  const p95LinePts = mapped.filter((m): m is typeof m & { p95Y: number } => m.p95Y !== null);

  return (
    <div className="glass-surface dev-panel">
      <h3 className="dev-section-title">
        {showP95 ? "Độ trễ trung bình & P95 theo phiên bản (ms)" : "Độ trễ trung bình qua các lượt chạy (ms)"}
      </h3>
      <div className="chart-legend">
        <span>
          <span className="legend-dot" style={{ background: "#818CF8" }} />
          Độ trễ trung bình (ms)
        </span>
        {showP95 && (
          <span>
            <span className="legend-dot" style={{ background: "#FBBF24" }} />
            Độ trễ P95 (ms)
          </span>
        )}
      </div>
      <div className="chart-svg-wrap" tabIndex={minWidth ? 0 : undefined} aria-label={ariaLabel} role="region">
        <svg viewBox={`0 0 ${width} 210`} style={{ minWidth }} width="100%" height="210" role="img" aria-label={ariaLabel}>
          {ticks.map((tick) => {
            const y = 175 - (tick / ceilLat) * 140;
            return (
              <g key={tick}>
                <line
                  x1={52}
                  y1={y}
                  x2={width - 20}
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
          {avgLinePts.length > 1 && (
            <polyline
              points={avgLinePts.map((p) => `${p.x},${p.avgY}`).join(" ")}
              fill="none"
              stroke="#818CF8"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {p95LinePts.length > 1 && (
            <polyline
              points={p95LinePts.map((p) => `${p.x},${p.p95Y}`).join(" ")}
              fill="none"
              stroke="#FBBF24"
              strokeWidth={2}
              strokeDasharray="5 4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {mapped.map(({ x, avgY, p95Y, point, idx }) => {
            const isSel = idx === selectedIdx;
            return (
              <g key={point.version}>
                {p95Y !== null && point.p95 !== null && (
                  <circle
                    cx={x}
                    cy={p95Y}
                    r={isSel ? 5.5 : 4}
                    fill="#FBBF24"
                    stroke="#0A0B10"
                    strokeWidth={1.5}
                  />
                )}
                {avgY !== null && point.avg !== null && (
                  <>
                    <circle
                      cx={x}
                      cy={avgY}
                      r={isSel ? 7 : 5}
                      fill={isSel ? "#34D399" : "#818CF8"}
                      stroke="#0A0B10"
                      strokeWidth={2}
                    />
                    <text
                      x={x}
                      y={avgY - 12}
                      textAnchor="middle"
                      fill="#F1F5F9"
                      fontSize={10.5}
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      {Math.round(point.avg)}ms
                    </text>
                  </>
                )}
                <text
                  x={x}
                  y={196}
                  textAnchor="middle"
                  fill={isSel ? "#E0E7FF" : "#94A3B8"}
                  fontSize={10}
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {point.version}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function AdlcDashboard({
  accessToken,
  sessionRuns,
  selectedAdlcIdx,
  setSelectedAdlcIdx,
}: {
  accessToken?: string | null;
  sessionRuns: readonly SessionRunRecord[];
  selectedAdlcIdx: number;
  setSelectedAdlcIdx: (index: number) => void;
}) {
  const [groupBy, setGroupBy] = useState<AdlcGroupBy>("prompt_version");
  const [windowDays, setWindowDays] = useState<AdlcWindowDays>(30);
  const [selectedServerIdx, setSelectedServerIdx] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [serverState, setServerState] = useState<ServerAdlcState>({
    status: "loading",
    series: [],
    error: null,
  });

  const loadMetrics = useCallback((signal?: AbortSignal) => {
    setServerState((prev) => ({ ...prev, status: "loading", error: null }));
    const { from, to } = buildWindowRange(windowDays);
    return getAdlcMetrics({ groupBy, from, to }, signal, accessToken)
      .then((res) => {
        if (signal?.aborted) return;
        const series = Array.isArray(res?.series) ? res.series : [];
        setServerState({ status: "ready", series, error: null });
        setSelectedServerIdx(0);
      })
      .catch((error: unknown) => {
        if (signal?.aborted || isAbortError(error)) return;
        const message =
          error instanceof ApiError
            ? formatErrorMessage(error.code, error.message)
            : "Không thể tải chỉ số ADLC từ máy chủ (/api/dev/metrics/adlc).";
        setServerState({ status: "error", series: [], error: message });
      });
  }, [groupBy, windowDays, accessToken]);

  useEffect(() => {
    const controller = new AbortController();
    void loadMetrics(controller.signal);
    return () => controller.abort();
  }, [loadMetrics, reloadNonce, sessionRuns.length]);

  const safeServerIdx = Math.min(selectedServerIdx, Math.max(0, serverState.series.length - 1));
  const selectedServerPoint = serverState.series[safeServerIdx] ?? null;

  const sessionData = computeAdlcSeries(sessionRuns);
  const safeSessionIdx = Math.min(selectedAdlcIdx, Math.max(0, sessionData.series.length - 1));
  const selectedSessionSeries = sessionData.series[safeSessionIdx] ?? null;

  const hasServerSeries = serverState.status === "ready" && serverState.series.length > 0;
  const hasSessionSeries = sessionData.series.length > 0;

  return (
    <div
      data-testid="dev-adlc-panel"
      style={{ display: "flex", flexDirection: "column", gap: "20px", minWidth: 0, maxWidth: "100%" }}
    >
      {/* Server ADLC Query Controls */}
      <div className="glass-surface dev-panel" data-testid="dev-adlc-controls">
        <div className="article-meta-row">
          <div>
            <h3 className="dev-section-title">Chỉ số ADLC từ máy chủ (/api/dev/metrics/adlc)</h3>
            <p className="feed-desc" style={{ margin: "4px 0 0" }}>
              Tổng hợp tỉ lệ nhận định được hỗ trợ, mâu thuẫn, độ trễ (TB/P95) và tỉ lệ nhãn phản
              hồi thủ công theo từng phiên bản prompt hoặc pipeline.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="adlc-refresh-btn"
            disabled={serverState.status === "loading"}
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            {serverState.status === "loading" ? (
              <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>Làm mới</span>
          </button>
        </div>

        <div className="dev-form-grid">
          <div className="dev-field">
            <label htmlFor="adlc-group-by">Nhóm theo (group_by)</label>
            <select
              id="adlc-group-by"
              data-testid="adlc-group-by-select"
              className="glass-select"
              value={groupBy}
              onChange={(event) => setGroupBy(event.target.value as AdlcGroupBy)}
            >
              <option value="prompt_version">Phiên bản Prompt (prompt_version)</option>
              <option value="pipeline_version">Phiên bản Pipeline (pipeline_version)</option>
            </select>
          </div>

          <div className="dev-field">
            <label htmlFor="adlc-window-days">Khoảng thời gian (tối đa 90 ngày)</label>
            <select
              id="adlc-window-days"
              data-testid="adlc-window-select"
              className="glass-select"
              value={windowDays}
              onChange={(event) => setWindowDays(Number(event.target.value) as AdlcWindowDays)}
            >
              <option value={7}>7 ngày qua</option>
              <option value={30}>30 ngày qua</option>
              <option value={90}>90 ngày qua</option>
            </select>
          </div>
        </div>
      </div>

      {/* Loading State */}
      {serverState.status === "loading" && !hasServerSeries && (
        <div className="glass-surface dev-panel" data-testid="dev-adlc-loading" role="status">
          <div className="source-tag-group">
            <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span className="feed-desc" style={{ margin: 0 }}>
              Đang tải dữ liệu đánh giá ADLC từ máy chủ…
            </span>
          </div>
        </div>
      )}

      {/* Error State */}
      {serverState.status === "error" && serverState.error && (
        <div role="alert" data-testid="dev-adlc-error" className="status-banner error">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <strong>Không thể tải chỉ số ADLC từ máy chủ</strong>
            <p style={{ margin: "2px 0 0" }}>{serverState.error}</p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="adlc-retry-btn"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            Thử lại
          </button>
        </div>
      )}

      {/* Empty State when both server and session are empty */}
      {serverState.status === "ready" && !hasServerSeries && !hasSessionSeries && (
        <div className="glass-surface dev-panel" data-testid="dev-adlc-empty">
          <h3 className="dev-section-title">Chưa có dữ liệu đánh giá ADLC</h3>
          <p className="feed-desc" style={{ margin: 0 }}>
            Chưa có lượt chạy nào trong {windowDays} ngày qua trên kho Dev Studio. Hãy chạy thử
            nghiệm ở tab “Đầu vào thử nghiệm” hoặc nút “Chạy thử nghiệm Pipeline”, sau đó gán nhãn
            nhận định để theo dõi tỉ lệ xác minh, độ trễ và phản hồi theo từng phiên bản.
          </p>
        </div>
      )}

      {/* Real Server ADLC Metrics */}
      {hasServerSeries && selectedServerPoint && (
        <div
          data-testid="dev-adlc-server-metrics"
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          <div className="glass-surface dev-panel">
            <div className="article-meta-row">
              <h3 className="dev-section-title">
                Phiên bản: {selectedServerPoint.version} ({selectedServerPoint.runs} lượt chạy)
              </h3>
              <div className="version-pills">
                {serverState.series.map((point, idx) => (
                  <button
                    key={point.version}
                    type="button"
                    className={`btn btn-sm${idx === safeServerIdx ? " btn-primary" : ""}`}
                    data-testid={`adlc-server-version-${point.version}`}
                    aria-pressed={idx === safeServerIdx}
                    onClick={() => setSelectedServerIdx(idx)}
                  >
                    <span className="wrap-anywhere" style={{ minWidth: 0, maxWidth: "100%" }}>
                      {point.version}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="source-tag-group">
              <span className="meta-badge verified">
                Được hỗ trợ (supported): {selectedServerPoint.supported} (
                {formatPct(selectedServerPoint.supported_ratio)}%)
              </span>
              <span className="meta-badge contradicted">
                Mâu thuẫn (contradicted): {selectedServerPoint.contradicted} (
                {formatPct(selectedServerPoint.contradicted_ratio)}%)
              </span>
              <span className="meta-badge ttl">
                Độ trễ TB: {formatLatencyLabel(selectedServerPoint.avg_latency_ms)}
              </span>
              <span className="meta-badge ttl">
                Độ trễ P95: {formatLatencyLabel(selectedServerPoint.p95_latency_ms)}
              </span>
            </div>

            {/* Feedback Ratios Breakdown */}
            <div className="adlc-feedback-block" data-testid="adlc-feedback-ratios">
              <div className="field-label">Tỉ lệ nhãn phản hồi thủ công (feedback)</div>
              {(() => {
                const { correct, incorrect, unsure } = selectedServerPoint.feedback_ratios;
                const cPct = formatPct(correct);
                const iPct = formatPct(incorrect);
                const uPct = formatPct(unsure);
                const hasFeedback = correct + incorrect + unsure > 0;
                return hasFeedback ? (
                  <>
                    <div className="adlc-feedback-bar" aria-hidden="true">
                      {cPct > 0 && (
                        <span className="adlc-fb-seg correct" style={{ width: `${cPct}%` }} />
                      )}
                      {iPct > 0 && (
                        <span className="adlc-fb-seg incorrect" style={{ width: `${iPct}%` }} />
                      )}
                      {uPct > 0 && (
                        <span className="adlc-fb-seg unsure" style={{ width: `${uPct}%` }} />
                      )}
                    </div>
                    <div className="source-tag-group">
                      <span className="meta-badge verified">Đúng (correct): {cPct}%</span>
                      <span className="meta-badge contradicted">Sai (incorrect): {iPct}%</span>
                      <span className="meta-badge">Chưa chắc (unsure): {uPct}%</span>
                    </div>
                  </>
                ) : (
                  <p className="feed-desc" style={{ margin: 0 }}>
                    Chưa có nhãn đánh giá thủ công nào cho phiên bản này.
                  </p>
                );
              })()}
            </div>
          </div>

          <div className="dev-grid-2">
            <SupportedContradictedChart
              points={serverState.series.map((p) => ({
                version: p.version,
                supPct: formatPct(p.supported_ratio),
                conPct: formatPct(p.contradicted_ratio),
              }))}
              selectedIdx={safeServerIdx}
              ariaLabel="Tỉ lệ nhận định được hỗ trợ và mâu thuẫn theo phiên bản từ máy chủ"
            />
            <LatencyChart
              points={serverState.series.map((p) => ({
                version: p.version,
                avg: p.avg_latency_ms,
                p95: p.p95_latency_ms,
              }))}
              selectedIdx={safeServerIdx}
              showP95
              ariaLabel="Độ trễ trung bình và P95 theo phiên bản từ máy chủ"
            />
          </div>
        </div>
      )}

      {/* Current-Tab Session Runs Breakdown (preserves per-run inspection & FE-30/FE-39/FE-42) */}
      {hasSessionSeries && selectedSessionSeries && (
        <div
          data-testid="dev-adlc-session-panel"
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          <div className="glass-surface dev-panel">
            <div className="article-meta-row">
              <h3 className="dev-section-title">
                Phiên hiện tại · Cấu hình: {selectedSessionSeries.version} ({selectedSessionSeries.runs} lượt chạy)
              </h3>
              <div className="version-pills">
                {sessionData.series.map((point, idx) => (
                  <button
                    key={point.version}
                    type="button"
                    className={`btn btn-sm${idx === safeSessionIdx ? " btn-primary" : ""}`}
                    aria-pressed={idx === safeSessionIdx}
                    onClick={() => setSelectedAdlcIdx(idx)}
                  >
                    <span className="wrap-anywhere" style={{ minWidth: 0, maxWidth: "100%" }}>
                      {point.version}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="source-tag-group">
              <span className="meta-badge verified">
                Được hỗ trợ (supported): {selectedSessionSeries.supported} (
                {Math.round(selectedSessionSeries.supported_ratio * 100)}%)
              </span>
              <span className="meta-badge contradicted">
                Mâu thuẫn (contradicted): {selectedSessionSeries.contradicted}
              </span>
              <span className="meta-badge ttl">
                Độ trễ trung bình: {selectedSessionSeries.avg_latency_ms} ms
              </span>
            </div>
          </div>

          <div className="glass-surface dev-panel">
            <h3 className="dev-section-title" id="adlc-runs-heading">
              Độ trễ từng lượt chạy trong phiên
            </h3>
            <ul className="history-list" aria-labelledby="adlc-runs-heading">
              {sessionRuns
                .filter((run) => run.pipelineLabel === selectedSessionSeries.version)
                .map((run) => (
                  <li key={run.id} className="article-meta-row" data-testid={`adlc-run-${run.runId}`}>
                    <span className="wrap-anywhere font-mono" translate="no">
                      {run.runId}
                    </span>
                    <span className="feed-domain">{run.durationMs} ms</span>
                  </li>
                ))}
            </ul>
          </div>

          {!hasServerSeries && (
            <div className="dev-grid-2">
              <SupportedContradictedChart
                points={sessionData.series.map((p) => {
                  const total = p.supported + p.contradicted;
                  return {
                    version: p.version,
                    supPct: total > 0 ? (p.supported / total) * 100 : 0,
                    conPct: total > 0 ? (p.contradicted / total) * 100 : 0,
                  };
                })}
                selectedIdx={safeSessionIdx}
                ariaLabel="Tỉ lệ nhận định được xác minh và mâu thuẫn trong phiên"
              />
              <LatencyChart
                points={sessionData.series.map((p) => ({
                  version: p.version,
                  avg: p.avg_latency_ms,
                  p95: null,
                }))}
                selectedIdx={safeSessionIdx}
                showP95={false}
                ariaLabel="Độ trễ trung bình qua các lượt chạy trong phiên"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
