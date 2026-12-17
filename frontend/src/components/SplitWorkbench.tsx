import { useEffect, useMemo, useState } from "react";
import type { BriefResult, OriginType } from "../api/types.ts";
import { DigestItemCard } from "./DigestItemCard.tsx";
import type { ActiveCitation } from "./DigestItemCard.tsx";
import { ExportToolbar } from "./ExportToolbar.tsx";
import { SlidingTabs } from "./SlidingTabs.tsx";
import { SourcePane } from "./SourcePane.tsx";

type DigestFilter = "all" | "contradicted" | "in_profile";
type MobilePane = "digest" | "source";

interface SplitWorkbenchProps {
  result: BriefResult;
  onNotify?: (message: string) => void;
}

function inferOrigin(url: string, sourceOrigin: OriginType | null | undefined): OriginType {
  if (sourceOrigin) return sourceOrigin;
  if (url.startsWith("veribrief://upload/")) return "upload";
  if (url.startsWith("veribrief://paste/")) return "paste";
  return "web";
}

export function SplitWorkbench({ result, onNotify }: SplitWorkbenchProps) {
  const [digestFilter, setDigestFilter] = useState<DigestFilter>("all");
  const [mobilePane, setMobilePane] = useState<MobilePane>("digest");
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(
    result.sources[0]?.article_id ?? null,
  );
  const [activeCitation, setActiveCitation] = useState<ActiveCitation | null>(null);

  useEffect(() => {
    setDigestFilter("all");
    setSelectedArticleId(result.sources[0]?.article_id ?? null);
    setActiveCitation(null);
    setMobilePane("digest");
  }, [result.run_id, result.sources]);

  const originByArticle = useMemo(() => {
    const map = new Map<string, OriginType>();
    for (const src of result.sources) {
      map.set(src.article_id, inferOrigin(src.url, src.origin_type));
    }
    return map;
  }, [result.sources]);

  const fallbackQuotesByArticle = useMemo(() => {
    const record: Record<string, string[]> = {};
    for (const item of result.items) {
      for (const claim of [...item.claims, ...item.contradicted_claims]) {
        for (const ev of claim.evidence) {
          const list = record[ev.article_id] ?? [];
          if (!list.includes(ev.quote)) {
            list.push(ev.quote);
          }
          record[ev.article_id] = list;
        }
      }
    }
    return record;
  }, [result.items]);

  const contradictedCount = useMemo(
    () => result.items.filter((item) => item.contradicted_claims.length > 0).length,
    [result.items],
  );

  const inProfileCount = useMemo(
    () => result.items.filter((item) => item.match_tier === "in_profile").length,
    [result.items],
  );

  const visibleItems = useMemo(() => {
    if (digestFilter === "contradicted") {
      return result.items.filter((item) => item.contradicted_claims.length > 0);
    }
    if (digestFilter === "in_profile") {
      return result.items.filter((item) => item.match_tier === "in_profile");
    }
    return result.items;
  }, [result.items, digestFilter]);

  const activeSourceKeywords = useMemo(() => {
    if (!selectedArticleId) return [];
    const matched = result.items.find((item) => item.article_ids.includes(selectedArticleId));
    return matched?.matched_keywords ?? [];
  }, [result.items, selectedArticleId]);

  const handleSelectCitation = (citation: Omit<ActiveCitation, "nonce">) => {
    setSelectedArticleId(citation.articleId);
    setActiveCitation({
      ...citation,
      nonce: Date.now(),
    });
    if (typeof window !== "undefined" && window.innerWidth <= 1080) {
      setMobilePane("source");
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }} data-testid="split-workbench">
      {/* Digest Filter Sub-Tabs + Export Actions */}
      <div className="digest-toolbar">
        <SlidingTabs<DigestFilter>
          ariaLabel="Lọc bài viết trong bản tin"
          testId="digest-filter-tabs"
          value={digestFilter}
          onChange={setDigestFilter}
          items={[
            { id: "all", label: `Tất cả bài (${result.items.length})`, testId: "digest-tab-all" },
            {
              id: "contradicted",
              label: `Có mâu thuẫn (${contradictedCount})`,
              testId: "digest-tab-contradicted",
            },
            {
              id: "in_profile",
              label: `Khớp hồ sơ (${inProfileCount})`,
              testId: "digest-tab-in-profile",
            },
          ]}
        />

        <ExportToolbar result={result} onNotify={onNotify} />
      </div>

      {/* Mobile-Only Split View Switcher */}
      <div className="mobile-split-tabs">
        <SlidingTabs<MobilePane>
          ariaLabel="Chuyển cột đọc trên di động"
          testId="mobile-split-tabs"
          value={mobilePane}
          onChange={setMobilePane}
          items={[
            { id: "digest", label: "Bản tin xác minh", testId: "mobile-pane-digest" },
            { id: "source", label: "Nguồn gốc đối chiếu", testId: "mobile-pane-source" },
          ]}
        />
      </div>

      {/* Split Editorial Digest & 0-Based Source Verification */}
      <div className="split-editorial" data-mobile-pane={mobilePane}>
        <div className="digest-column" data-testid="digest-column">
          {visibleItems.length === 0 ? (
            <div className="glass-surface article-card">
              <h2 className="article-headline">Không có bài viết nào trong nhóm lọc này</h2>
              <p className="feed-desc">
                Hãy chuyển sang mục “Tất cả bài” để xem toàn bộ nhận định đã kiểm chứng trong phiên
                chạy này.
              </p>
              <div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setDigestFilter("all")}
                >
                  Xem tất cả bài
                </button>
              </div>
            </div>
          ) : (
            visibleItems.map((item) => {
              const primaryArticleId = item.article_ids[0];
              const origin = inferOrigin(
                item.url,
                primaryArticleId ? originByArticle.get(primaryArticleId) : undefined,
              );
              return (
                <DigestItemCard
                  key={item.id}
                  item={item}
                  originType={origin}
                  verifiedRun={result.verified}
                  activeCitation={activeCitation}
                  onSelectCitation={handleSelectCitation}
                />
              );
            })
          )}
        </div>

        <SourcePane
          sources={result.sources}
          selectedArticleId={selectedArticleId}
          onSelectArticle={setSelectedArticleId}
          activeCitation={activeCitation}
          fallbackQuotesByArticle={fallbackQuotesByArticle}
          highlightKeywords={activeSourceKeywords}
        />
      </div>
    </div>
  );
}
