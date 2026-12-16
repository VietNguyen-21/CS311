import { computeAdlcSeries } from "../lib/presets.ts";
import type { SessionRunRecord } from "../lib/presets.ts";

export function AdlcDashboard({
  sessionRuns,
  selectedAdlcIdx,
  setSelectedAdlcIdx,
}: {
  sessionRuns: readonly SessionRunRecord[];
  selectedAdlcIdx: number;
  setSelectedAdlcIdx: (index: number) => void;
}) {
  const adlcData = computeAdlcSeries(sessionRuns);
  const safeAdlcIdx = Math.min(selectedAdlcIdx, Math.max(0, adlcData.series.length - 1));
  const selectedSeries = adlcData.series[safeAdlcIdx] ?? null;

  return (
    <div
      data-testid="dev-adlc-panel"
      style={{ display: "flex", flexDirection: "column", gap: "20px", minWidth: 0, maxWidth: "100%" }}
    >
      {adlcData.series.length === 0 ? (
        <div className="glass-surface dev-panel" data-testid="dev-adlc-empty">
          <h3 className="dev-section-title">Bảng đánh giá ADLC / SDLC</h3>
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
                      aria-pressed={idx === safeAdlcIdx}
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
                  Được hỗ trợ (supported): {selectedSeries.supported} (
                  {Math.round(selectedSeries.supported_ratio * 100)}%)
                </span>
                <span className="meta-badge contradicted">
                  Mâu thuẫn (contradicted): {selectedSeries.contradicted}
                </span>
                <span className="meta-badge ttl">
                  Độ trễ trung bình: {selectedSeries.avg_latency_ms} ms
                </span>
              </div>
            </div>
          )}

          {selectedSeries && (
            <div className="glass-surface dev-panel">
              <h3 className="dev-section-title" id="adlc-runs-heading">Độ trễ từng lượt chạy</h3>
              <ul className="history-list" aria-labelledby="adlc-runs-heading">
                {sessionRuns.filter((run) => run.pipelineLabel === selectedSeries.version).map((run) => (
                  <li key={run.id} className="article-meta-row" data-testid={`adlc-run-${run.runId}`}>
                    <span className="wrap-anywhere font-mono" translate="no">{run.runId}</span>
                    <span className="feed-domain">{run.durationMs} ms</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="dev-grid-2">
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
                          {point.version.slice(0, 14)}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>

            <div className="glass-surface dev-panel">
              <h3 className="dev-section-title">Độ trễ trung bình qua các lượt chạy (ms)</h3>
              <div className="chart-legend">
                <span>
                  <span className="legend-dot" style={{ background: "#818CF8" }} />
                  Độ trễ trung bình mỗi lượt (ms)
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
                          <g key={point.version}>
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
  );
}
