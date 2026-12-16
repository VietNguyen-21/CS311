import {
  AlertOctagon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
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
  if (origin === "upload") {
    return <Upload className="h-3 w-3" aria-hidden="true" />;
  }
  if (origin === "paste") {
    return <FileText className="h-3 w-3" aria-hidden="true" />;
  }
  return <Globe className="h-3 w-3" aria-hidden="true" />;
}

function CitationChip({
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
  const activeStyle =
    kind === "supported"
      ? "border-supported bg-supported text-white"
      : "border-contradicted bg-contradicted text-white";

  const idleStyle =
    kind === "supported"
      ? "border-supported-border bg-supported-bg text-supported hover:border-supported"
      : "border-contradicted-border bg-contradicted-bg text-contradicted hover:border-contradicted";

  return (
    <button
      type="button"
      data-testid={`citation-${claim.id}-${evidence.article_id}-${evidence.sentence_id}`}
      data-citation-article={evidence.article_id}
      data-citation-sentence={evidence.sentence_id}
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex min-h-[44px] min-w-[44px] max-w-full items-center justify-center rounded border px-2.5 py-2 text-left font-mono text-xs [overflow-wrap:anywhere] transition-colors duration-150 sm:min-h-[36px] sm:px-2 sm:py-1 ${
        active ? activeStyle : idleStyle
      }`}
      translate="no"
    >
      [{evidence.article_id} · câu #{evidence.sentence_id}]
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

  return (
    <article
      data-testid={`digest-item-${item.id}`}
      className="rounded-lg border border-border bg-surface p-5"
    >
      {/* Top badges row */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 font-medium text-ink-muted">
          <OriginIcon origin={originType} />
          <span>{ORIGIN_LABELS[originType]}</span>
        </span>

        {item.match_tier === "filter_fill" && (
          <span className="inline-flex items-center rounded border border-warning-border bg-warning-bg px-2 py-0.5 font-medium text-warning">
            Mở rộng từ bộ lọc
          </span>
        )}

        <span className="text-ink-muted">
          {formatDateTime(item.published_at)}
        </span>
      </div>

      {/* Title */}
      <h3 className="mt-2.5 font-serif text-lg leading-snug font-semibold text-pretty text-ink [overflow-wrap:anywhere] sm:text-xl">
        <SafeHighlight text={item.title} keywords={item.matched_keywords} />
      </h3>

      {/* Source / Safe Link */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
        {externalHref ? (
          <a
            href={externalHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-accent underline-offset-2 hover:underline max-sm:min-h-11 max-sm:min-w-11"
          >
            <span className="break-all">{item.source || externalHref}</span>
            <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </a>
        ) : (
          <span className="min-w-0 font-medium text-ink-muted [overflow-wrap:anywhere]">
            Nguồn: {item.source || ORIGIN_LABELS[originType]}
          </span>
        )}
      </div>

      {/* Matched keywords */}
      {item.matched_keywords.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-ink-muted">Từ khóa khớp:</span>
          {item.matched_keywords.map((keyword) => (
            <span
              key={keyword}
              className="max-w-full rounded bg-highlight-bg px-1.5 py-0.5 text-[11px] font-medium text-ink [overflow-wrap:anywhere]"
            >
              {keyword}
            </span>
          ))}
        </div>
      )}

      {/* Summary & optional translation */}
      {item.summary && (
        <p className="mt-3.5 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
          <SafeHighlight text={item.summary} keywords={item.matched_keywords} />
        </p>
      )}

      {item.translation && (
        <div className="mt-3 rounded-md border border-border bg-bg px-3.5 py-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
            Bản dịch tiếng Việt
          </p>
          <p className="mt-1 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
            <SafeHighlight text={item.translation} keywords={item.matched_keywords} />
          </p>
        </div>
      )}

      {/* Published claims */}
      <div className="mt-4 space-y-2.5 border-t border-border pt-4">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
          {verifiedRun
            ? `Nhận định đã kiểm chứng (${publishedClaims.length})`
            : `Nhận định chưa kiểm chứng (${publishedClaims.length})`}
        </h4>

        {publishedClaims.length === 0 ? (
          <p className="rounded-md border border-border bg-bg px-3 py-2.5 text-xs text-ink-muted">
            Bị giữ lại — không có nhận định nào vượt qua bước kiểm chứng nguồn.
          </p>
        ) : (
          <ul className="space-y-2.5">
            {publishedClaims.map((claim) => {
              const verdictKind: "supported" | "contradicted" =
                claim.verdict === "contradicted" ? "contradicted" : "supported";
              return (
                <li
                  key={claim.id}
                  data-testid={`claim-${claim.id}`}
                  className="rounded-md border border-border bg-bg/50 px-3.5 py-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {claim.published && claim.verdict === "supported" ? (
                      <span className="inline-flex items-center gap-1 rounded border border-supported-border bg-supported-bg px-2 py-0.5 text-[11px] font-medium text-supported">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        <span>Được nguồn xác nhận</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded border border-warning-border bg-warning-bg px-2 py-0.5 text-[11px] font-medium text-warning">
                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                        <span>Chưa xuất bản ({claim.verdict})</span>
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-ink-muted" translate="no">
                      {claim.id}
                    </span>
                  </div>

                  <p className="mt-2 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
                    <SafeHighlight text={claim.text} keywords={item.matched_keywords} />
                  </p>

                  {claim.evidence.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {claim.evidence.map((ev) => {
                        const isActive =
                          activeCitation !== null &&
                          activeCitation.claimId === claim.id &&
                          activeCitation.articleId === ev.article_id &&
                          activeCitation.sentenceId === ev.sentence_id;
                        return (
                          <CitationChip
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
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Collapsed contradicted claims */}
      {item.contradicted_claims.length > 0 && (
        <div className="mt-4 rounded-md border border-contradicted-border bg-contradicted-bg/40">
          <button
            type="button"
            aria-expanded={showContradicted}
            data-testid={`contradicted-toggle-${item.id}`}
            onClick={() => setShowContradicted((prev) => !prev)}
            className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-contradicted"
          >
            <span className="flex items-center gap-1.5">
              <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Thông tin mâu thuẫn (không xuất bản) ({item.contradicted_claims.length})
              </span>
            </span>
            {showContradicted ? (
              <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
          </button>

          {showContradicted && (
            <ul className="space-y-2.5 border-t border-contradicted-border px-3.5 py-3">
              {item.contradicted_claims.map((claim) => (
                <li
                  key={claim.id}
                  data-testid={`claim-${claim.id}`}
                  className="rounded-md border border-contradicted-border bg-surface p-3"
                >
                  <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{claim.text}</p>
                  {claim.reason && (
                    <p className="mt-1 text-xs text-contradicted [overflow-wrap:anywhere]">{claim.reason}</p>
                  )}

                  {claim.evidence.map((ev) => {
                    const isActive =
                      activeCitation !== null &&
                      activeCitation.claimId === claim.id &&
                      activeCitation.articleId === ev.article_id &&
                      activeCitation.sentenceId === ev.sentence_id;
                    return (
                      <div
                        key={`${claim.id}-${ev.article_id}-${ev.sentence_id}`}
                        className="mt-2 space-y-2"
                      >
                        <blockquote className="border-l-2 border-contradicted bg-contradicted-bg/50 px-3 py-1.5 text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">
                          “{ev.quote}”
                        </blockquote>
                        <CitationChip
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
                    );
                  })}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}
