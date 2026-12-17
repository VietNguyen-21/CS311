import { AlertCircle, CheckCircle2, Database, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getStorageStatus, refreshDevCorpus } from "../api/client.ts";
import { isAbortError } from "../api/sse.ts";
import type {
  CorpusRefreshResult,
  CoverageStatus,
  KeyStatus,
  StorageStatus,
  TableCounts,
} from "../api/types.ts";
import {
  formatCount,
  formatDateTime,
  formatDurationMs,
  formatErrorMessage,
} from "../lib/messages.ts";

interface LoadState {
  status: "loading" | "ready" | "error";
  data: StorageStatus | null;
  error: string | null;
}

const TABLE_ROWS: ReadonlyArray<{ key: keyof TableCounts; label: string }> = [
  { key: "articles", label: "Bài viết" },
  { key: "sources", label: "Nguồn tin" },
  { key: "runs", label: "Lượt chạy" },
  { key: "crawl_cache", label: "Bộ đệm thu thập" },
  { key: "feedback", label: "Nhãn phản hồi" },
  { key: "profiles", label: "Hồ sơ" },
];

const SERVER_KEY_ROWS: ReadonlyArray<{
  key: keyof StorageStatus["deployment"]["server_keys_status"];
  envName: string;
}> = [
  { key: "gemini", envName: "GEMINI_API_KEY" },
  { key: "groq", envName: "GROQ_API_KEY" },
  { key: "openai", envName: "OPENAI_API_KEY" },
  { key: "cron_secret", envName: "CRON_SECRET" },
  { key: "service_role", envName: "SUPABASE_SERVICE_ROLE_KEY" },
];

const COVERAGE_STATUS_META: Record<CoverageStatus, { badgeClass: string; label: string }> = {
  healthy: { badgeClass: "verified", label: "Ổn định (healthy)" },
  stale: { badgeClass: "warning", label: "Cũ (stale)" },
  empty: { badgeClass: "contradicted", label: "Trống (empty)" },
};

function extractHostOnly(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.host || null;
  } catch {
    return null;
  }
}

function readClientEnvStatus(): { supabaseHost: string | null; anonKeyStatus: KeyStatus } {
  const supabaseHost = extractHostOnly(import.meta.env.VITE_SUPABASE_URL);
  const rawAnonKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY ?? "").trim();
  return {
    supabaseHost,
    anonKeyStatus: rawAnonKey.length > 0 ? "configured" : "missing",
  };
}

function formatKeyBadge(status: KeyStatus): { badgeClass: string; label: string } {
  return status === "configured"
    ? { badgeClass: "verified", label: "Đã cấu hình (configured)" }
    : { badgeClass: "warning", label: "Thiếu (missing)" };
}

function formatExpiryRange(minIso: string | null, maxIso: string | null): string {
  if (!minIso && !maxIso) return "—";
  if (minIso && maxIso) {
    const minLabel = formatDateTime(minIso);
    const maxLabel = formatDateTime(maxIso);
    return minLabel === maxLabel ? minLabel : `${minLabel} → ${maxLabel}`;
  }
  return formatDateTime(minIso ?? maxIso);
}

export function StorageStatusPanel() {
  const [loadState, setLoadState] = useState<LoadState>({
    status: "loading",
    data: null,
    error: null,
  });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshResult, setRefreshResult] = useState<CorpusRefreshResult | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const loadAbortRef = useRef<AbortController | null>(null);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const fetchStatus = useCallback(() => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;

    setLoadState((prev) => ({ ...prev, status: "loading", error: null }));

    return getStorageStatus(controller.signal)
      .then((data) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setLoadState({ status: "ready", data, error: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error) || !mountedRef.current) return;
        const message =
          error instanceof ApiError
            ? formatErrorMessage(error.code, error.message)
            : "Không thể tải trạng thái kho dữ liệu (/api/dev/storage/status).";
        setLoadState((prev) => ({
          status: "error",
          data: prev.data,
          error: message,
        }));
      });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void fetchStatus();
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
      refreshAbortRef.current?.abort();
    };
  }, [fetchStatus]);

  const handleRefreshCorpus = async () => {
    if (refreshing) return;
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;

    setRefreshing(true);
    setRefreshError(null);

    try {
      const result = await refreshDevCorpus(controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      setRefreshResult(result);
      await fetchStatus();
    } catch (error: unknown) {
      if (controller.signal.aborted || isAbortError(error) || !mountedRef.current) return;
      const message =
        error instanceof ApiError
          ? formatErrorMessage(error.code, error.message)
          : "Không thể làm mới kho nguồn dùng chung (/api/dev/corpus/refresh).";
      setRefreshError(message);
    } finally {
      if (mountedRef.current) {
        setRefreshing(false);
      }
    }
  };

  const clientEnv = readClientEnvStatus();
  const data = loadState.data;
  const deployment = data?.deployment ?? null;
  const coverage = data?.coverage ?? null;
  const tables = data?.tables ?? null;
  const isStorageUnavailable = data?.storage_status === "unavailable";

  return (
    <div
      data-testid="dev-storage-panel"
      style={{ display: "flex", flexDirection: "column", gap: "20px", minWidth: 0, maxWidth: "100%" }}
    >
      {/* Header & Refresh Action */}
      <div className="glass-surface dev-panel">
        <div className="article-meta-row">
          <div>
            <h3 className="dev-section-title">Supabase &amp; Kho dữ liệu</h3>
            <p className="feed-desc" style={{ margin: "4px 0 0" }}>
              Giám sát độ phủ nguồn dùng chung, độ dày bảng cơ sở dữ liệu, cấu hình triển khai và
              kích hoạt làm mới kho nguồn trực tiếp trong Dev Studio.
            </p>
          </div>

          <div className="source-tag-group">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="storage-reload-btn"
              disabled={loadState.status === "loading" || refreshing}
              onClick={() => void fetchStatus()}
            >
              {loadState.status === "loading" ? (
                <Loader2
                  size={14}
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <RefreshCw size={14} aria-hidden="true" />
              )}
              <span>Tải lại trạng thái</span>
            </button>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="storage-refresh-corpus-btn"
              disabled={refreshing}
              onClick={() => void handleRefreshCorpus()}
            >
              {refreshing ? (
                <Loader2
                  size={14}
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <Database size={14} aria-hidden="true" />
              )}
              <span>{refreshing ? "Đang làm mới kho nguồn…" : "Làm mới kho nguồn ngay"}</span>
            </button>
          </div>
        </div>

        {/* Refresh Result Summary */}
        {refreshResult && (
          <div
            className="storage-refresh-summary"
            data-testid="storage-refresh-result"
            role="status"
          >
            <div className="article-meta-row">
              <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "13px" }}>
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>Kết quả làm mới kho nguồn</span>
              </strong>
              {refreshResult.partial && (
                <span className="meta-badge warning">Hoàn thành một phần (partial)</span>
              )}
            </div>

            <div className="source-tag-group">
              <span className="meta-badge ttl">
                Đã tải (fetched): {formatCount(refreshResult.fetched)}
              </span>
              <span className="meta-badge verified">
                Thêm mới (inserted): {formatCount(refreshResult.inserted)}
              </span>
              <span className="meta-badge ttl">
                Cập nhật (updated): {formatCount(refreshResult.updated)}
              </span>
              <span className="meta-badge ttl">
                Dọn hết hạn (purged): {formatCount(refreshResult.purged)}
              </span>
              <span
                className={`meta-badge ${refreshResult.errors_count > 0 ? "contradicted" : "verified"}`}
              >
                Lỗi (errors_count): {formatCount(refreshResult.errors_count)}
              </span>
              <span className="meta-badge ttl">
                Thời gian: {formatDurationMs(refreshResult.duration_ms) || "0 ms"}
              </span>
            </div>

            {refreshResult.errors.length > 0 && (
              <ul className="storage-error-list" data-testid="storage-refresh-errors-list">
                {refreshResult.errors.map((err, idx) => (
                  <li key={`${err.source_id}-${err.code}-${idx}`} className="font-mono wrap-anywhere">
                    {err.source_id}: {err.code}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Refresh Error */}
        {refreshError && (
          <div role="alert" data-testid="storage-refresh-error" className="status-banner error">
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
            <div>
              <strong>Làm mới kho nguồn thất bại</strong>
              <p style={{ margin: "2px 0 0" }}>{refreshError}</p>
            </div>
          </div>
        )}
      </div>

      {/* Initial Loading State */}
      {loadState.status === "loading" && !data && (
        <div className="glass-surface dev-panel" data-testid="storage-status-loading" role="status">
          <div className="source-tag-group">
            <Loader2
              size={15}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span className="feed-desc" style={{ margin: 0 }}>
              Đang tải thông tin Supabase và độ phủ kho dữ liệu…
            </span>
          </div>
        </div>
      )}

      {/* Fetch Error Banner */}
      {loadState.status === "error" && loadState.error && (
        <div role="alert" data-testid="storage-status-error" className="status-banner error">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <strong>Không thể tải trạng thái kho dữ liệu</strong>
            <p style={{ margin: "2px 0 0" }}>{loadState.error}</p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="storage-retry-btn"
            onClick={() => void fetchStatus()}
          >
            Thử lại
          </button>
        </div>
      )}

      {/* Degraded Storage Notice */}
      {isStorageUnavailable && (
        <div role="alert" data-testid="storage-unavailable-banner" className="status-banner warning">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div>
            <strong>Kho dữ liệu hiện không khả dụng (unavailable)</strong>
            <p style={{ margin: "2px 0 0" }}>
              Không thể đọc bảng độ phủ và số dòng DB. Thông tin triển khai bên dưới vẫn được hiển
              thị để kiểm tra cấu hình kết nối.
            </p>
          </div>
        </div>
      )}

      {/* Coverage Table */}
      {coverage && (
        <div className="glass-surface dev-panel" data-testid="storage-coverage-panel">
          <div className="article-meta-row">
            <h3 className="dev-section-title">
              Bảng độ phủ nguồn dùng chung ({formatCount(coverage.sources.length)} nguồn)
            </h3>
            <span className="feed-domain">
              Cập nhật lúc: {formatDateTime(coverage.generated_at)}
            </span>
          </div>

          {coverage.sources.length === 0 ? (
            <p className="feed-desc" style={{ margin: 0 }}>
              Chưa có nguồn dùng chung nào được cấu hình trong kho dữ liệu.
            </p>
          ) : (
            <div className="storage-table-wrap" role="region" aria-label="Bảng độ phủ nguồn dùng chung" tabIndex={0}>
              <table className="storage-table" data-testid="storage-coverage-table">
                <thead>
                  <tr>
                    <th scope="col">Tên nguồn</th>
                    <th scope="col">Loại</th>
                    <th scope="col">Locator</th>
                    <th scope="col">Tổng bài</th>
                    <th scope="col">Bài còn hạn</th>
                    <th scope="col">Bài mới nhất</th>
                    <th scope="col">Hạn lưu trữ (min / max)</th>
                    <th scope="col">Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {coverage.sources.map((src) => {
                    const meta = COVERAGE_STATUS_META[src.status] ?? {
                      badgeClass: "ttl",
                      label: src.status,
                    };
                    return (
                      <tr key={src.source_id} data-testid={`coverage-row-${src.source_id}`}>
                        <td className="storage-cell-name">{src.name}</td>
                        <td>
                          <span className="meta-badge ttl" translate="no">
                            {src.kind}
                          </span>
                        </td>
                        <td className="font-mono wrap-anywhere" translate="no">
                          {src.locator}
                        </td>
                        <td className="font-mono storage-cell-num">
                          {formatCount(src.article_count)}
                        </td>
                        <td className="font-mono storage-cell-num">
                          {formatCount(src.live_count)}
                        </td>
                        <td className="font-mono">
                          {src.latest_published_at ? formatDateTime(src.latest_published_at) : "—"}
                        </td>
                        <td className="font-mono">
                          {formatExpiryRange(src.expires_at_min, src.expires_at_max)}
                        </td>
                        <td>
                          <span
                            className={`meta-badge ${meta.badgeClass}`}
                            data-testid={`coverage-status-${src.source_id}`}
                          >
                            {meta.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Database Table Counts */}
      {tables && (
        <div className="glass-surface dev-panel" data-testid="storage-tables-panel">
          <h3 className="dev-section-title">Độ dày bảng DB</h3>
          <div className="storage-metrics-grid">
            {TABLE_ROWS.map((row) => (
              <div
                key={row.key}
                className="glass-subtle storage-metric-tile"
                data-testid={`table-count-${row.key}`}
              >
                <span className="storage-metric-name font-mono" translate="no">
                  {row.key}
                </span>
                <strong className="storage-metric-value font-mono">
                  {formatCount(tables[row.key])}
                </strong>
                <span className="feed-domain">{row.label}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Deployment & Key Diagnostics */}
      {deployment && (
        <div className="glass-surface dev-panel" data-testid="storage-deployment-panel">
          <h3 className="dev-section-title">Triển khai &amp; Trạng thái khóa</h3>

          <div className="dev-grid-2">
            {/* Connection & Auth */}
            <div className="glass-subtle storage-detail-box">
              <div className="field-label">Kết nối cơ sở dữ liệu &amp; Xác thực</div>
              <dl className="storage-kv-list">
                <div className="storage-kv-row">
                  <dt>Backend lưu trữ</dt>
                  <dd className="font-mono" translate="no">
                    {deployment.storage_backend}
                  </dd>
                </div>
                <div className="storage-kv-row">
                  <dt>DATABASE_URL</dt>
                  <dd>
                    <span
                      className={`meta-badge ${deployment.db_configured ? "verified" : "warning"}`}
                    >
                      {deployment.db_configured ? "Đã cấu hình" : "Chưa cấu hình"}
                    </span>
                  </dd>
                </div>
                <div className="storage-kv-row">
                  <dt>Máy chủ Postgres (host)</dt>
                  <dd className="font-mono wrap-anywhere" translate="no">
                    {deployment.supabase_host ?? "—"}
                  </dd>
                </div>
                <div className="storage-kv-row">
                  <dt>Cổng kết nối (port)</dt>
                  <dd className="source-tag-group">
                    <span className="font-mono" translate="no">
                      {deployment.pooler_port ?? "—"}
                    </span>
                    {deployment.pooler_port !== null && (
                      <span
                        className={`meta-badge ${deployment.transaction_pooler ? "verified" : "warning"}`}
                        data-testid="storage-pooler-badge"
                      >
                        {deployment.transaction_pooler
                          ? "Transaction Pooler (6543)"
                          : "Không phải Transaction Pooler"}
                      </span>
                    )}
                  </dd>
                </div>
                <div className="storage-kv-row">
                  <dt>Xác thực (Auth)</dt>
                  <dd>
                    <span
                      className={`meta-badge ${deployment.auth_enabled ? "verified" : "ttl"}`}
                    >
                      {deployment.auth_enabled ? "Đang bật" : "Đang tắt"}
                    </span>
                  </dd>
                </div>
                <div className="storage-kv-row">
                  <dt>Public Supabase URL (server)</dt>
                  <dd className="font-mono wrap-anywhere" translate="no">
                    {deployment.public_supabase_url ?? "Chưa cấu hình"}
                  </dd>
                </div>
              </dl>
            </div>

            {/* Server & Client Keys */}
            <div className="glass-subtle storage-detail-box">
              <div className="field-label">Khóa máy chủ &amp; Cấu hình trình duyệt</div>
              <dl className="storage-kv-list">
                {SERVER_KEY_ROWS.map(({ key, envName }) => {
                  const status = deployment.server_keys_status[key];
                  const badge = formatKeyBadge(status);
                  return (
                    <div key={key} className="storage-kv-row" data-testid={`server-key-${key}`}>
                      <dt className="font-mono" translate="no">
                        {envName}
                      </dt>
                      <dd>
                        <span className={`meta-badge ${badge.badgeClass}`}>{badge.label}</span>
                      </dd>
                    </div>
                  );
                })}

                <div className="storage-kv-row" data-testid="client-env-supabase-url">
                  <dt className="font-mono" translate="no">
                    VITE_SUPABASE_URL (host)
                  </dt>
                  <dd className="font-mono wrap-anywhere" translate="no">
                    {clientEnv.supabaseHost ?? "Chưa cấu hình"}
                  </dd>
                </div>

                <div className="storage-kv-row" data-testid="client-env-supabase-anon-key">
                  <dt className="font-mono" translate="no">
                    VITE_SUPABASE_ANON_KEY
                  </dt>
                  <dd>
                    {(() => {
                      const badge = formatKeyBadge(clientEnv.anonKeyStatus);
                      return (
                        <span className={`meta-badge ${badge.badgeClass}`}>{badge.label}</span>
                      );
                    })()}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
