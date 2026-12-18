import { ExternalLink, ShieldCheck } from "lucide-react";
import type { DiscoverCard as DiscoverCardDto, FilterContentKind } from "../api/types.ts";
import { formatRelativeTimeVi } from "../lib/discover.ts";
import { CONTENT_KIND_LABELS, formatDateTime } from "../lib/messages.ts";
import { safeHttpUrl } from "../lib/urls.ts";
import { SafeHighlight } from "./SafeHighlight.tsx";

interface DiscoverCardProps {
  card: DiscoverCardDto;
  variant: "featured" | "grid";
  selected: boolean;
  selectionDisabled?: boolean;
  serverAiUnavailable?: boolean;
  onToggleSelect: (articleId: string) => void;
  onVerifySingle: (card: DiscoverCardDto) => void;
}

function formatContentKind(kind: string): string {
  if (kind in CONTENT_KIND_LABELS) {
    return CONTENT_KIND_LABELS[kind as FilterContentKind];
  }
  return kind || "Bài viết";
}

function formatLanguageLabel(language: string | null): string {
  if (language === "vi") return "Tiếng Việt";
  if (language === "en") return "Tiếng Anh";
  return language ? language.toUpperCase() : "Chưa gắn nhãn";
}

export function DiscoverCard({
  card,
  variant,
  selected,
  selectionDisabled = false,
  serverAiUnavailable = false,
  onToggleSelect,
  onVerifySingle,
}: DiscoverCardProps) {
  const safeHref = safeHttpUrl(card.url);
  const relativeTime = formatRelativeTimeVi(card.published_at);
  const fullTime = formatDateTime(card.published_at);

  const chipSource =
    card.matched_keywords.length > 0 ? card.matched_keywords : card.matched_clusters;
  const visibleChips = chipSource.slice(0, 3);
  const overflowCount = Math.max(0, chipSource.length - visibleChips.length);

  const hasKeywordMetadata =
    card.matched_clusters.length > 0 || card.matched_keywords.length > 0;

  if (variant === "featured") {
    return (
      <article
        className={`discover-card is-featured${selected ? " is-selected" : ""}`}
        data-testid={`discover-card-featured-${card.article_id}`}
        data-article-id={card.article_id}
      >
        <div className="discover-featured-main">
          <div className="discover-card-meta">
            <span className="discover-source-name">{card.source}</span>
            {card.source_kind && (
              <span className="discover-kind-tag" translate="no">
                {card.source_kind}
              </span>
            )}
            <span aria-hidden="true">·</span>
            <time dateTime={card.published_at} title={fullTime}>
              {relativeTime}
            </time>
            <span className="meta-badge verified">
              {card.match_tier === "in_profile" ? "Khớp hồ sơ" : "Nổi bật"}
            </span>
          </div>

          <h2 className="discover-featured-title">
            <button
              type="button"
              className="discover-title-btn"
              disabled={serverAiUnavailable}
              aria-describedby={serverAiUnavailable ? "server-ai-unavailable-notice" : undefined}
              onClick={() => onVerifySingle(card)}
            >
              <SafeHighlight text={card.title} keywords={card.matched_keywords} />
            </button>
          </h2>

          <p className="discover-card-excerpt">{card.excerpt}</p>

          <div className="discover-card-footer">
            {safeHref ? (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="external-source-link"
                aria-label={`Mở bài viết gốc: ${card.title}`}
              >
                <span>Đọc nguồn gốc</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            ) : (
              <span className="feed-domain">{card.source}</span>
            )}

            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid={`discover-verify-${card.article_id}`}
              disabled={serverAiUnavailable}
              aria-describedby={serverAiUnavailable ? "server-ai-unavailable-notice" : undefined}
              onClick={() => onVerifySingle(card)}
            >
              <ShieldCheck size={15} aria-hidden="true" />
              <span>Kiểm chứng</span>
            </button>
          </div>
        </div>

        <div className="discover-featured-inset" data-testid="discover-featured-inset">
          {hasKeywordMetadata ? (
            <div>
              <h3 className="discover-inset-heading">Cụm chủ đề khớp</h3>
              <div className="discover-chips-row">
                {(card.matched_clusters.length > 0
                  ? card.matched_clusters
                  : card.matched_keywords
                )
                  .slice(0, 6)
                  .map((item, idx) => (
                    <span
                      key={`${card.article_id}-fc-${idx}-${item}`}
                      className="discover-kw-chip"
                    >
                      {item}
                    </span>
                  ))}
              </div>
              {card.matched_clusters.length > 0 && card.matched_keywords.length > 0 && (
                <div className="discover-chips-row" style={{ marginTop: "8px" }}>
                  {card.matched_keywords.slice(0, 5).map((kw, idx) => (
                    <span
                      key={`${card.article_id}-fkw-${idx}-${kw}`}
                      className="discover-kw-chip"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              )}
              <dl className="discover-inset-meta-list" style={{ marginTop: "12px" }}>
                <div className="discover-inset-meta-row">
                  <dt>Loại nội dung</dt>
                  <dd>{formatContentKind(card.content_kind)}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <dl className="discover-inset-meta-list" data-testid="discover-featured-fallback-meta">
              <div className="discover-inset-meta-row">
                <dt>Nguồn tin</dt>
                <dd>
                  {card.source}
                  {card.source_kind ? ` (${card.source_kind})` : ""}
                </dd>
              </div>
              <div className="discover-inset-meta-row">
                <dt>Loại nội dung</dt>
                <dd>{formatContentKind(card.content_kind)}</dd>
              </div>
              <div className="discover-inset-meta-row">
                <dt>Ngôn ngữ bài viết</dt>
                <dd>{formatLanguageLabel(card.language)}</dd>
              </div>
              <div className="discover-inset-meta-row">
                <dt>Xuất bản</dt>
                <dd>{fullTime}</dd>
              </div>
            </dl>
          )}

          <label className="discover-select-label inline">
            <input
              type="checkbox"
              className="discover-checkbox"
              data-testid={`discover-select-${card.article_id}`}
              checked={selected}
              disabled={!selected && selectionDisabled}
              onChange={() => onToggleSelect(card.article_id)}
            />
            <span>Thêm vào danh sách kiểm chứng</span>
          </label>
        </div>
      </article>
    );
  }

  return (
    <article
      className={`discover-card${selected ? " is-selected" : ""}`}
      data-testid={`discover-card-${card.article_id}`}
      data-article-id={card.article_id}
    >
      <div className="discover-card-head">
        <div className="discover-card-meta">
          <span className="discover-source-name">{card.source}</span>
          {card.source_kind && (
            <span className="discover-kind-tag" translate="no">
              {card.source_kind}
            </span>
          )}
          <span aria-hidden="true">·</span>
          <time dateTime={card.published_at} title={fullTime}>
            {relativeTime}
          </time>
        </div>

        <label
          className="discover-select-label"
          aria-label={`Chọn bài viết "${card.title}" để kiểm chứng`}
        >
          <input
            type="checkbox"
            className="discover-checkbox"
            data-testid={`discover-select-${card.article_id}`}
            checked={selected}
            disabled={!selected && selectionDisabled}
            onChange={() => onToggleSelect(card.article_id)}
          />
        </label>
      </div>

      <h3 className="discover-card-title">
        <button
          type="button"
          className="discover-title-btn"
          disabled={serverAiUnavailable}
          aria-describedby={serverAiUnavailable ? "server-ai-unavailable-notice" : undefined}
          onClick={() => onVerifySingle(card)}
        >
          <SafeHighlight text={card.title} keywords={card.matched_keywords} />
        </button>
      </h3>

      <p className="discover-card-excerpt">{card.excerpt}</p>

      {visibleChips.length > 0 && (
        <div className="discover-chips-row">
          {visibleChips.map((chip, idx) => (
            <span key={`${card.article_id}-kw-${idx}-${chip}`} className="discover-kw-chip">
              {chip}
            </span>
          ))}
          {overflowCount > 0 && <span className="discover-kw-chip">+{overflowCount}</span>}
        </div>
      )}

      <div className="discover-card-footer">
        {safeHref ? (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="external-source-link"
            aria-label={`Mở bài viết gốc: ${card.title}`}
          >
            <ExternalLink size={14} aria-hidden="true" />
            <span>Nguồn gốc</span>
          </a>
        ) : (
          <span className="feed-domain">{card.source}</span>
        )}

        <button
          type="button"
          className="discover-verify-btn"
          data-testid={`discover-verify-${card.article_id}`}
          disabled={serverAiUnavailable}
          aria-describedby={serverAiUnavailable ? "server-ai-unavailable-notice" : undefined}
          onClick={() => onVerifySingle(card)}
        >
          <ShieldCheck size={14} aria-hidden="true" />
          <span>Kiểm chứng</span>
        </button>
      </div>
    </article>
  );
}
