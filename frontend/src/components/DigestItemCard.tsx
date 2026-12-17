import {
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FileText,
  Globe,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { useState } from "react";
import type { ClaimView, DigestItemView, Evidence, OriginType } from "../api/types.ts";
import { ORIGIN_LABELS, formatDateTime } from "../lib/messages.ts";
import { safeHttpUrl } from "../lib/urls.ts";
import { SafeHighlight } from "./SafeHighlight.tsx";

export interface ActiveCitation {
  articleId: string;
  sentenceId: number;
  claimId: string;
  verdict: "supported" | "contradicted";
  quote: string;
  nonce: number;
}

interface DigestItemCardProps {
  item: DigestItemView;
  originType: OriginType;
  verifiedRun: boolean;
  activeCitation: ActiveCitation | null;
  onSelectCitation: (citation: Omit<ActiveCitation, "nonce">) => void;
}

function OriginIcon({ origin }: { origin: OriginType }) {
  if (origin === "upload") return <Upload size={12} aria-hidden="true" />;
  if (origin === "paste") return <FileText size={12} aria-hidden="true" />;
  return <Globe size={12} aria-hidden="true" />;
}

function formatBackgroundEntry(entry: Record<string, unknown>): string | null {
  const title = typeof entry.title === "string" ? entry.title.trim() : "";
  const summary = typeof entry.summary === "string" ? entry.summary.trim() : "";
  const source = typeof entry.source === "string" ? entry.source.trim() : "";
  if (title && summary) return `${title} — ${summary}`;
  if (title) return source ? `${title} (${source})` : title;
  if (summary) return summary;
  return null;
}

function CitationPill({
  claim,
  evidence,
  kind,
  active,
  onClick,
}: {
  claim: ClaimView;
  evidence: Evidence;
  kind: "supported" | "contradicted";
  active: boolean;
  onClick: () => void;
}) {
  const label =
    kind === "contradicted"
      ? `[#${evidence.sentence_id}] Đối chiếu câu mâu thuẫn`
      : `[#${evidence.sentence_id}] Xem câu gốc`;

  return (
    <button
      type="button"
      data-testid={`citation-${claim.id}-${evidence.article_id}-${evidence.sentence_id}`}
      data-citation-article={evidence.article_id}
      data-citation-sentence={evidence.sentence_id}
      aria-pressed={active}
      onClick={onClick}
      className={`cite-pill${kind === "contradicted" ? " contra-cite" : ""}${active ? " active" : ""}`}
    >
      <span>{label}</span>
    </button>
  );
}

export function DigestItemCard({
  item,
  originType,
  verifiedRun,
  activeCitation,
  onSelectCitation,
}: DigestItemCardProps) {
  const [showContradicted, setShowContradicted] = useState(false);

  const externalHref = safeHttpUrl(item.url);
  const publishedClaims = verifiedRun
    ? item.claims.filter((claim) => claim.published === true)
    : item.claims;

  const backgroundLines = (item.background ?? [])
    .map((entry) => formatBackgroundEntry(entry))
    .filter((line): line is string => line !== null);

  const hasContextChange =
    item.what_changed.trim().length > 0 || backgroundLines.length > 0;

  const matchedClusters = (item.matched_clusters ?? []).filter(
    (cluster) => cluster.trim().length > 0,
  );

  return (
    <article className="glass-surface article-card" data-testid={`digest-item-${item.id}`}>
      {/* Meta row */}
      <div className="article-meta-row">
        <div className="source-tag-group">
          <span className="meta-badge">
            <OriginIcon origin={originType} />
            <span>{item.source || ORIGIN_LABELS[originType]}</span>
          </span>

          {verifiedRun ? (
            <span className="meta-badge verified">
              {publishedClaims.length} nhận định xác minh
            </span>
          ) : (
            <span className="meta-badge warning">Chưa kiểm chứng</span>
          )}

          {item.match_tier === "filter_fill" && (
            <span className="meta-badge warning">Mở rộng từ bộ lọc</span>
          )}
        </div>

        <span className="meta-badge ttl">{formatDateTime(item.published_at)}</span>
      </div>

      {/* Headline */}
      <h2 className="article-headline">
        <SafeHighlight text={item.title} keywords={item.matched_keywords} />
      </h2>

      {/* Safe External Link or Synthetic Origin Text */}
      <div className="source-tag-group">
        {externalHref ? (
          <a
            href={externalHref}
            target="_blank"
            rel="noopener noreferrer"
            className="external-source-link"
            data-testid={`digest-link-${item.id}`}
          >
            <span>{item.source || externalHref}</span>
            <ExternalLink size={13} style={{ flexShrink: 0 }} aria-hidden="true" />
          </a>
        ) : (
          <span className="feed-domain">
            Nguồn nội bộ: {item.source || ORIGIN_LABELS[originType]}
          </span>
        )}
      </div>

      {/* Matched Synonym Clusters (Wave 2 VI-EN retrieval, SafeHighlight only) */}
      {matchedClusters.length > 0 && (
        <div
          className="matched-clusters-row"
          data-testid={`matched-clusters-${item.id}`}
          aria-label="Cụm chủ đề khớp"
        >
          <span className="field-label">Cụm chủ đề:</span>
          <div className="source-tag-group">
            {matchedClusters.map((cluster, idx) => (
              <span
                key={`${item.id}-cluster-${idx}-${cluster}`}
                className="meta-badge cluster-badge wrap-anywhere"
                data-testid={`matched-cluster-${item.id}-${idx}`}
              >
                <SafeHighlight text={cluster} keywords={item.matched_keywords} />
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Bối cảnh thay đổi (what_changed / background) */}
      {hasContextChange && (
        <div className="what-changed" data-testid={`what-changed-${item.id}`}>
          <div className="what-changed-label">Bối cảnh thay đổi</div>
          {item.what_changed.trim().length > 0 && (
            <p className="what-changed-text">
              <SafeHighlight text={item.what_changed} keywords={item.matched_keywords} />
            </p>
          )}
          {backgroundLines.length > 0 && (
            <ul className="background-list">
              {backgroundLines.map((line, idx) => (
                <li key={`${item.id}-bg-${idx}`} className="wrap-anywhere">
                  <SafeHighlight text={line} keywords={item.matched_keywords} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Vietnamese translation if provided */}
      {item.translation.trim().length > 0 && (
        <div className="translation-box" data-testid={`translation-${item.id}`}>
          <div className="translation-label">Bản dịch tiếng Việt</div>
          <p className="claim-text">
            <SafeHighlight text={item.translation} keywords={item.matched_keywords} />
          </p>
        </div>
      )}

      {/* Verified Claims */}
      <div className="claims-list">
        {publishedClaims.length === 0 ? (
          <div className="claim-item">
            <p className="claim-text" style={{ color: "var(--ink-secondary)" }}>
              Đã giữ lại — chưa có nhận định nào khớp đủ bằng chứng từ câu nguồn.
            </p>
          </div>
        ) : (
          publishedClaims.map((claim) => {
            const verdictKind: "supported" | "contradicted" =
              claim.verdict === "contradicted" ? "contradicted" : "supported";
            const isClaimActive = activeCitation?.claimId === claim.id;

            return (
              <div
                key={claim.id}
                data-testid={`claim-${claim.id}`}
                className={`claim-item${isClaimActive ? " active-claim" : ""}`}
              >
                <p className="claim-text">
                  <SafeHighlight text={claim.text} keywords={item.matched_keywords} />
                </p>

                <div className="claim-foot">
                  {claim.published && claim.verdict === "supported" ? (
                    <span className="verdict-pill">
                      <CheckCircle2 size={14} aria-hidden="true" />
                      <span>Khớp nguyên văn nguồn gốc</span>
                    </span>
                  ) : (
                    <span className="verdict-pill unverified">
                      <ShieldAlert size={14} aria-hidden="true" />
                      <span>Chưa xuất bản ({claim.verdict})</span>
                    </span>
                  )}

                  {claim.evidence.length > 0 && (
                    <div className="cite-pills-group">
                      {claim.evidence.map((ev) => {
                        const isActive =
                          activeCitation !== null &&
                          activeCitation.claimId === claim.id &&
                          activeCitation.articleId === ev.article_id &&
                          activeCitation.sentenceId === ev.sentence_id;

                        return (
                          <CitationPill
                            key={`${claim.id}-${ev.article_id}-${ev.sentence_id}`}
                            claim={claim}
                            evidence={ev}
                            kind={verdictKind}
                            active={isActive}
                            onClick={() =>
                              onSelectCitation({
                                articleId: ev.article_id,
                                sentenceId: ev.sentence_id,
                                claimId: claim.id,
                                verdict: verdictKind,
                                quote: ev.quote,
                              })
                            }
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Collapsible Contradicted Claims */}
      {item.contradicted_claims.length > 0 && (
        <div className="contra-wrap">
          <button
            type="button"
            className="contra-toggle"
            data-testid={`contradicted-toggle-${item.id}`}
            aria-expanded={showContradicted}
            onClick={() => setShowContradicted((prev) => !prev)}
          >
            <span>
              Thông tin mâu thuẫn đã chặn ({item.contradicted_claims.length})
            </span>
            <ChevronDown size={16} className="contra-chevron" aria-hidden="true" />
          </button>

          {showContradicted && (
            <div className="contra-body">
              {item.contradicted_claims.map((claim) => (
                <div
                  key={claim.id}
                  data-testid={`claim-${claim.id}`}
                  className="contra-item"
                >
                  <p className="contra-draft">Bản nháp bị chặn: “{claim.text}”</p>
                  {claim.reason && <p className="contra-reason">{claim.reason}</p>}

                  {claim.evidence.map((ev) => {
                    const isActive =
                      activeCitation !== null &&
                      activeCitation.claimId === claim.id &&
                      activeCitation.articleId === ev.article_id &&
                      activeCitation.sentenceId === ev.sentence_id;
                    return (
                      <div
                        key={`${claim.id}-${ev.article_id}-${ev.sentence_id}`}
                        style={{ display: "flex", flexDirection: "column", gap: "8px" }}
                      >
                        <blockquote className="contra-quote">“{ev.quote}”</blockquote>
                        <div className="claim-foot">
                          <span className="feed-domain">
                            Mâu thuẫn với nguồn gốc · Không xuất bản
                          </span>
                          <CitationPill
                            claim={claim}
                            evidence={ev}
                            kind="contradicted"
                            active={isActive}
                            onClick={() =>
                              onSelectCitation({
                                articleId: ev.article_id,
                                sentenceId: ev.sentence_id,
                                claimId: claim.id,
                                verdict: "contradicted",
                                quote: ev.quote,
                              })
                            }
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
}
