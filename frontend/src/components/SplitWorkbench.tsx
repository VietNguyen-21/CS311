import { BookOpen, CheckCircle2, FileCheck2, ShieldOff } from "lucide-react";
import { useEffect, useState } from "react";
import type { BriefResult, OriginType } from "../api/types.ts";
import { handleRovingTabKeyDown } from "../lib/rovingTab.ts";
import { DigestItemCard } from "./DigestItemCard.tsx";
import type { ActiveCitation } from "./DigestItemCard.tsx";
import { ExportToolbar } from "./ExportToolbar.tsx";
import { SourcePane } from "./SourcePane.tsx";

interface SplitWorkbenchProps {
  result: BriefResult;
}

function resolveOrigin(result: BriefResult, articleIds: string[], url: string): OriginType {
  for (const id of articleIds) {
    const match = result.sources.find((src) => src.article_id === id);
    if (match?.origin_type) {
      return match.origin_type;
    }
  }
  if (url.startsWith("veribrief://upload/")) {
    return "upload";
  }
  if (url.startsWith("veribrief://paste/")) {
    return "paste";
  }
  return "web";
}

export function SplitWorkbench({ result }: SplitWorkbenchProps) {
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(
    result.sources[0]?.article_id ?? null,
  );
  const [activeCitation, setActiveCitation] = useState<ActiveCitation | null>(null);
  const [mobileTab, setMobileTab] = useState<"digest" | "sources">("digest");

  useEffect(() => {
    setSelectedArticleId(result.sources[0]?.article_id ?? null);
    setActiveCitation(null);
    setMobileTab("digest");
  }, [result.run_id, result.sources]);

  const handleSelectCitation = (citation: Omit<ActiveCitation, "nonce">) => {
    setSelectedArticleId(citation.articleId);
    setActiveCitation({ ...citation, nonce: Date.now() });
    setMobileTab("sources");
  };

  // Pre-collect quotes per article_id for expired-source fallback display
  const fallbackQuotesByArticle: Record<string, string[]> = {};
  for (const item of result.items) {
    for (const claim of [...item.claims, ...item.contradicted_claims]) {
      for (const ev of claim.evidence) {
        if (!fallbackQuotesByArticle[ev.article_id]) {
          fallbackQuotesByArticle[ev.article_id] = [];
        }
        if (!fallbackQuotesByArticle[ev.article_id].includes(ev.quote)) {
          fallbackQuotesByArticle[ev.article_id].push(ev.quote);
        }
      }
    }
  }

  const publishedClaimsTotal = result.items.reduce(
    (sum, item) => sum + item.claims.filter((claim) => claim.published).length,
    0,
  );

  return (
    <section aria-label="Kết quả kiểm chứng và nguồn đối chiếu" className="space-y-4">
      {/* Summary & Export bar */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            {result.verified ? (
              <span className="inline-flex items-center gap-1.5 rounded border border-supported-border bg-supported-bg px-2.5 py-0.5 text-xs font-medium text-supported">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Đã kiểm chứng nguồn</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded border border-warning-border bg-warning-bg px-2.5 py-0.5 text-xs font-medium text-warning">
                <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Chưa kiểm chứng (dev)</span>
              </span>
            )}
            <span className="font-mono text-xs text-ink-muted" translate="no">
              {result.run_id}
            </span>
          </div>
          <p className="text-xs text-ink-muted">
            <span className="font-mono font-medium tabular-nums text-ink">
              {result.items.length}
            </span>{" "}
            mục tin ·{" "}
            <span className="font-mono font-medium tabular-nums text-ink">
              {publishedClaimsTotal}
            </span>{" "}
            nhận định xuất bản ·{" "}
            <span className="font-mono font-medium tabular-nums text-ink">
              {result.sources.length}
            </span>{" "}
            bài nguồn đối chiếu
          </p>
        </div>

        <ExportToolbar result={result} />
      </div>

      {/* Mobile / Tablet tab switcher (< 1024px) */}
      <div
        role="tablist"
        aria-label="Chuyển đổi giữa bản tin và nguồn đối chiếu"
        className="grid grid-cols-2 gap-1.5 rounded-lg border border-border bg-surface p-1 lg:hidden"
      >
        <button
          type="button"
          role="tab"
          tabIndex={mobileTab === "digest" ? 0 : -1}
          data-testid="mobile-tab-digest"
          aria-selected={mobileTab === "digest"}
          onClick={() => setMobileTab("digest")}
          onKeyDown={(event) =>
            handleRovingTabKeyDown(event, 0, 2, (nextIndex) =>
              setMobileTab(nextIndex === 0 ? "digest" : "sources"),
            )
          }
          className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors duration-150 ${
            mobileTab === "digest"
              ? "bg-accent text-white"
              : "text-ink-muted hover:bg-bg hover:text-ink"
          }`}
        >
          <FileCheck2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Bản tin đã kiểm chứng</span>
        </button>
        <button
          type="button"
          role="tab"
          tabIndex={mobileTab === "sources" ? 0 : -1}
          data-testid="mobile-tab-sources"
          aria-selected={mobileTab === "sources"}
          onClick={() => setMobileTab("sources")}
          onKeyDown={(event) =>
            handleRovingTabKeyDown(event, 1, 2, (nextIndex) =>
              setMobileTab(nextIndex === 0 ? "digest" : "sources"),
            )
          }
          className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors duration-150 ${
            mobileTab === "sources"
              ? "bg-accent text-white"
              : "text-ink-muted hover:bg-bg hover:text-ink"
          }`}
        >
          <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Nguồn đối chiếu</span>
        </button>
      </div>

      {/* Two-column editorial split (>= 1024px) or active tab (< 1024px) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:items-start">
        <div
          className={`min-w-0 space-y-4 ${
            mobileTab === "digest" ? "block" : "hidden lg:block"
          }`}
        >
          {result.items.map((item) => (
            <DigestItemCard
              key={item.id}
              item={item}
              originType={resolveOrigin(result, item.article_ids, item.url)}
              verifiedRun={result.verified}
              activeCitation={activeCitation}
              onSelectCitation={handleSelectCitation}
            />
          ))}
        </div>

        <div
          className={`min-w-0 ${
            mobileTab === "sources" ? "block" : "hidden lg:block"
          }`}
        >
          <SourcePane
            sources={result.sources}
            selectedArticleId={selectedArticleId}
            onSelectArticle={setSelectedArticleId}
            activeCitation={activeCitation}
            fallbackQuotesByArticle={fallbackQuotesByArticle}
          />
        </div>
      </div>
    </section>
  );
}
