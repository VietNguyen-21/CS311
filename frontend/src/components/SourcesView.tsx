import { AlertCircle, Cloud, Loader2, Plus, Trash2, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { getCorpusStats } from "../api/client.ts";
import type { BriefResult, SourceCoverage } from "../api/types.ts";
import { formatCount, formatDateTime, sourceOverflowMessage } from "../lib/messages.ts";
import type { FollowedSource } from "../lib/presets.ts";
import { MAX_WEB_SOURCES, inferCustomSourceKind } from "../lib/requestBuilder.ts";
import { validateWebUrl } from "../lib/urls.ts";
import { SlidingTabs } from "./SlidingTabs.tsx";

type FeedCatFilter = "all" | "ai" | "infra";

interface SourcesViewProps {
  sources: readonly FollowedSource[];
  latestResult: BriefResult | null;
  serverAiUnavailable?: boolean;
  isSignedIn?: boolean;
  syncing?: boolean;
  pendingSources?: ReadonlySet<string>;
  syncError?: string | null;
  onRetrySync?: () => void;
  onToggleSource: (sourceId: string) => void;
  onAddCustomSource: (source: Omit<FollowedSource, "active">) => void;
  onRemoveCustomSource: (sourceId: string) => void;
  onSynthesize: () => void;
  onOpenBrief: () => void;
}

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/i;

function coverageKey(kind: string, locator: string): string {
  return `${kind}\n${locator.trim()}`;
}

export function SourcesView({
  sources,
  latestResult,
  serverAiUnavailable = false,
  isSignedIn = false,
  syncing = false,
  pendingSources,
  syncError = null,
  onRetrySync,
  onToggleSource,
  onAddCustomSource,
  onRemoveCustomSource,
  onSynthesize,
  onOpenBrief,
}: SourcesViewProps) {
  const [category, setCategory] = useState<FeedCatFilter>("all");
  const [urlInput, setUrlInput] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [coverageBySource, setCoverageBySource] = useState<ReadonlyMap<string, SourceCoverage> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getCorpusStats(controller.signal)
      .then((stats) => {
        if (controller.signal.aborted) return;
        if (stats?.storage_backend !== "supabase" || !Array.isArray(stats.sources)) {
          setCoverageBySource(null);
          return;
        }
        const mapped = new Map<string, SourceCoverage>();
        for (const entry of stats.sources) {
          mapped.set(coverageKey(entry.kind, entry.locator), entry);
        }
        setCoverageBySource(mapped);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCoverageBySource(null);
        }
      });
    return () => controller.abort();
  }, []);

  const activeCount = sources.filter((s) => s.active).length;

  const filteredSources = sources.filter(
    (s) => category === "all" || s.category === category,
  );

  const handleSubscribe = (event: FormEvent) => {
    event.preventDefault();
    if (syncing) return;
    const raw = urlInput.trim();
    const invalid = validateWebUrl(raw);
    if (invalid) {
      setUrlError(invalid);
      return;
    }
    const parsed = new URL(raw);
    if (PRIVATE_HOST_RE.test(parsed.hostname)) {
      setUrlError("SafeFetcher không cho phép theo dõi địa chỉ mạng nội bộ hoặc localhost.");
      return;
    }
    if (sources.some((s) => s.locator.toLowerCase() === raw.toLowerCase())) {
      setUrlError("Nguồn tin này đã có trong danh sách theo dõi.");
      return;
    }

    const kind = inferCustomSourceKind(raw);
    const host = parsed.hostname;
    const display = `${host}${parsed.pathname === "/" ? "" : parsed.pathname}`.slice(0, 48);

    onAddCustomSource({
      id: `custom-${crypto.randomUUID()}`,
      name: host,
      kind,
      locator: raw,
      displayDomain: display,
      category: "infra",
      ttlLabel: kind === "rss" ? "RSS tùy chỉnh" : "Trang web tùy chỉnh",
      custom: true,
      desc:
        kind === "rss"
          ? "Nguồn RSS/Atom đăng ký thủ công — thu thập qua SafeFetcher."
          : "Trang tin công nghệ đăng ký thủ công — trích xuất bài viết qua SafeFetcher.",
    });

    setUrlInput("");
    setUrlError(null);
  };

  return (
    <section
      className="view-section"
      data-testid="sources-view"
      aria-label="Kho nguồn và tin tức công nghệ"
    >
      {/* Add Custom RSS / Web Source URL */}
      <div className="glass-surface subscribe-bar">
        <div>
          <h2 className="source-doc-title">Theo dõi thêm RSS / Trang tin công nghệ</h2>
          <p className="feed-desc">
            SafeFetcher luôn chặn truy cập mạng nội bộ để chống SSRF. Trang web được kiểm tra
            robots.txt. Feed RSS, arXiv và GitHub được tải mà không kiểm tra tệp này.
            Mỗi lần tổng hợp dùng tối đa {MAX_WEB_SOURCES} nguồn đang bật. URL dạng feed tự động gán loại{" "}
            <span style={{ fontFamily: "var(--font-mono)" }}>rss</span>, trang bài viết gán{" "}
            <span style={{ fontFamily: "var(--font-mono)" }}>web</span>.
          </p>
        </div>

        <form className="subscribe-form" onSubmit={handleSubscribe} data-testid="add-source-form">
          <input
            type="url"
            className="glass-input"
            data-testid="custom-source-url-input"
            value={urlInput}
            onChange={(event) => {
              setUrlInput(event.target.value);
              setUrlError(null);
            }}
            placeholder="https://engineering.example.com/rss.xml"
            aria-label="Địa chỉ RSS hoặc trang tin công nghệ"
          />
          <button
            type="submit"
            className="btn btn-primary"
            data-testid="add-source-submit-btn"
            disabled={syncing}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Theo dõi nguồn tin</span>
          </button>
        </form>

        {urlError && (
          <p role="alert" data-testid="custom-source-error" className="probe-result err">
            {urlError}
          </p>
        )}
      </div>

      {/* Category Filter Sub-Tabs */}
      <div className="digest-toolbar">
        <SlidingTabs<FeedCatFilter>
          ariaLabel="Lọc danh mục nguồn tin"
          testId="source-category-tabs"
          value={category}
          onChange={setCategory}
          items={[
            { id: "all", label: "Tất cả nguồn", testId: "source-cat-all" },
            { id: "ai", label: "AI & Nghiên cứu", testId: "source-cat-ai" },
            { id: "infra", label: "Hạ tầng & Runtime", testId: "source-cat-infra" },
          ]}
        />
        <div className="source-tag-group">
          <span className="meta-badge ttl">
            Đang bật {activeCount}/{MAX_WEB_SOURCES} nguồn · SafeFetcher
          </span>
          {isSignedIn && (
            <span className="meta-badge verified" data-testid="sources-sync-badge">
              {syncing ? (
                <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Cloud size={13} aria-hidden="true" />
              )}
              <span>{syncing ? "Đang đồng bộ…" : "Đồng bộ tài khoản"}</span>
            </span>
          )}
        </div>
      </div>

      {activeCount > MAX_WEB_SOURCES && (
        <p role="status" className="status-banner warning">{sourceOverflowMessage(MAX_WEB_SOURCES)}</p>
      )}

      {isSignedIn && syncError && (
        <div role="alert" data-testid="sources-sync-error" className="status-banner error">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <strong>Lỗi đồng bộ nguồn theo dõi</strong>
            <p style={{ margin: "2px 0 0" }}>{syncError}</p>
          </div>
          {onRetrySync && (
            <button type="button" className="btn btn-sm" disabled={!!pendingSources?.size} onClick={onRetrySync}>
              Thử lại
            </button>
          )}
        </div>
      )}

      {/* Preset & Custom Sources Grid */}
      <div className="feeds-list" data-testid="sources-grid">
        {filteredSources.map((source) => {
          const coverage = coverageBySource?.get(coverageKey(source.kind, source.locator)) ?? null;
          return (
            <article
              key={source.id}
              className="glass-surface feed-card"
              data-testid={`source-preset-${source.id}`}
            >
              <div className="feed-card-head">
                <div style={{ minWidth: 0 }}>
                  <h3 className="feed-title">{source.name}</h3>
                  <div className="feed-domain" translate="no">
                    {source.displayDomain}
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  {source.custom && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      data-testid={`remove-source-${source.id}`}
                      aria-label={`Xóa nguồn ${source.name}`}
                      disabled={syncing || pendingSources?.has(source.id)}
                      onClick={() => onRemoveCustomSource(source.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  )}

                  <button
                    type="button"
                    className="switch-btn"
                    role="switch"
                    data-testid={`toggle-source-${source.id}`}
                    aria-checked={source.active}
                    disabled={syncing || pendingSources?.has(source.id)}
                    aria-label={`${source.active ? "Tắt" : "Bật"} theo dõi ${source.name}`}
                    onClick={() => onToggleSource(source.id)}
                  >
                    <span className="switch-track" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <p className="feed-desc">{source.desc}</p>

              {coverage && (
                <div className="source-coverage-row" data-testid={`source-coverage-${source.id}`}>
                  <span className={`meta-badge ${coverage.live_count > 0 ? "verified" : "ttl"}`}>
                    {formatCount(coverage.live_count)} bài trong kho
                  </span>
                  <span className="feed-domain">
                    Mới nhất:{" "}
                    {coverage.latest_published_at
                      ? formatDateTime(coverage.latest_published_at)
                      : "Chưa có"}
                  </span>
                </div>
              )}

              <div className="source-tag-group">
                <span className="meta-badge ttl" translate="no">
                  kind: {source.kind}
                </span>
                <span className="meta-badge ttl">{source.ttlLabel}</span>
                {source.kind === "web" && <span className="meta-badge verified">robots.txt</span>}
              </div>
            </article>
          );
        })}
      </div>

      {/* Real Collected Articles from Latest Run (Zero Fake Data) */}
      <div className="glass-surface edition-panel">
        <div className="article-meta-row">
          <h2 className="source-doc-title">Bài viết từ lần tổng hợp gần nhất</h2>
          {latestResult && latestResult.sources.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={onOpenBrief}>
              Xem bản tin đối chiếu
            </button>
          )}
        </div>

        {!latestResult || latestResult.sources.length === 0 ? (
          <div className="glass-subtle collected-row" data-testid="collected-empty">
            <p className="feed-desc">
              Chưa có bài viết nào được thu thập trong phiên này. Nhấn “Tổng hợp bản tin” để tải dữ
              liệu trực tiếp từ {activeCount} nguồn đang bật.
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={activeCount === 0 || serverAiUnavailable}
              aria-describedby={serverAiUnavailable ? "server-ai-unavailable-notice" : undefined}
              onClick={onSynthesize}
            >
              <Zap size={14} aria-hidden="true" />
              <span>Tổng hợp ngay</span>
            </button>
          </div>
        ) : (
          <div className="collected-list" data-testid="collected-list">
            {latestResult.sources.map((src) => (
              <div key={src.article_id} className="glass-subtle collected-row">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="source-tag-group" style={{ marginBottom: "6px" }}>
                    <span className="meta-badge">{src.source || "Nguồn web"}</span>
                    <span className="meta-badge ttl" translate="no">
                      {src.source_sentences.length} câu gốc
                    </span>
                    {src.published_at && (
                      <span className="feed-domain">{formatDateTime(src.published_at)}</span>
                    )}
                  </div>
                  <div
                    className="wrap-anywhere"
                    style={{ fontWeight: 600, fontSize: "14.5px" }}
                  >
                    {src.title || src.url}
                  </div>
                </div>
                <button type="button" className="btn btn-sm" onClick={onOpenBrief}>
                  Đọc đối chiếu
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
