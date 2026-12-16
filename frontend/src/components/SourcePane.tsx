import { BookOpen, Clock, ExternalLink } from "lucide-react";
import { useEffect, useRef } from "react";
import type { SourceView } from "../api/types.ts";
import { ORIGIN_LABELS, formatDateTime } from "../lib/messages.ts";
import { handleRovingTabKeyDown } from "../lib/rovingTab.ts";
import { safeHttpUrl } from "../lib/urls.ts";
import type { ActiveCitation } from "./DigestItemCard.tsx";
import { SafeHighlight } from "./SafeHighlight.tsx";

interface SourcePaneProps {
  sources: SourceView[];
  selectedArticleId: string | null;
  onSelectArticle: (articleId: string) => void;
  activeCitation: ActiveCitation | null;
  fallbackQuotesByArticle: Record<string, string[]>;
  highlightKeywords?: readonly string[];
}

export function SourcePane({
  sources,
  selectedArticleId,
  onSelectArticle,
  activeCitation,
  fallbackQuotesByArticle,
  highlightKeywords = [],
}: SourcePaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const tablistRef = useRef<HTMLDivElement>(null);

  const activeSource =
    sources.find((item) => item.article_id === selectedArticleId) ?? sources[0] ?? null;

  useEffect(() => {
    const list = tablistRef.current;
    const activeTabEl = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !activeTabEl) return;
    const elLeft = activeTabEl.offsetLeft;
    const elRight = elLeft + activeTabEl.offsetWidth;
    if (elLeft < list.scrollLeft) {
      list.scrollLeft = elLeft;
    } else if (elRight > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = elRight - list.clientWidth;
    }
  }, [activeSource?.article_id]);

  useEffect(() => {
    if (!activeCitation || !activeSource) return;
    if (activeSource.article_id !== activeCitation.articleId || activeSource.source_expired) {
      return;
    }
    const root = scrollRef.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(
      `[data-sentence-id="${activeCitation.sentenceId}"]`,
    );
    if (!target || typeof target.scrollIntoView !== "function") return;

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    target.scrollIntoView({
      behavior: reducedMotion ? "auto" : "smooth",
      block: "center",
    });
  }, [activeCitation, activeSource]);

  if (!activeSource) {
    return (
      <aside
        className="glass-surface source-pane"
        data-testid="source-pane"
        aria-label="Khung đối chiếu câu gốc 0-based"
      >
        <div className="source-pane-head">
          <h2 className="source-doc-title">Chưa có bài nguồn đang chọn</h2>
          <div className="source-doc-meta">
            <BookOpen size={14} aria-hidden="true" />
            <span>Tổng hợp bản tin để đối chiếu câu gốc 0-based</span>
          </div>
        </div>
      </aside>
    );
  }

  const safeHref = safeHttpUrl(activeSource.url);
  const expiredQuotes =
    activeCitation && activeCitation.articleId === activeSource.article_id
      ? [activeCitation.quote]
      : (fallbackQuotesByArticle[activeSource.article_id] ?? []);

  return (
    <aside
      className="glass-surface source-pane"
      data-testid="source-pane"
      aria-label="Khung đối chiếu câu gốc 0-based"
    >
      <div className="source-pane-head">
        {sources.length > 0 && (
          <div
            ref={tablistRef}
            className="source-switcher"
            role="tablist"
            aria-label="Chọn bài viết nguồn"
            data-testid="source-switcher"
          >
            {sources.map((src, index) => {
              const selected = src.article_id === activeSource.article_id;
              return (
                <button
                  key={src.article_id}
                  type="button"
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  data-testid={`source-tab-${src.article_id}`}
                  className={`source-tab${selected ? " active" : ""}`}
                  onClick={() => onSelectArticle(src.article_id)}
                  onKeyDown={(event) =>
                    handleRovingTabKeyDown(event, index, sources.length, (nextIndex) => {
                      const nextSource = sources[nextIndex];
                      if (nextSource) {
                        onSelectArticle(nextSource.article_id);
                      }
                    })
                  }
                >
                  {index + 1}. {src.source || src.title || src.article_id}
                </button>
              );
            })}
          </div>
        )}

        <h2 className="source-doc-title">
          {activeSource.title || activeSource.source || "Tài liệu nguồn"}
        </h2>

        <div className="source-doc-meta">
          {safeHref ? (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="external-source-link"
              data-testid="source-pane-external-link"
            >
              <span>{activeSource.source || safeHref}</span>
              <ExternalLink size={13} style={{ flexShrink: 0 }} aria-hidden="true" />
            </a>
          ) : (
            <span className="wrap-anywhere">
              {activeSource.source ||
                (activeSource.origin_type ? ORIGIN_LABELS[activeSource.origin_type] : "Nguồn nội bộ")}
            </span>
          )}
          <span aria-hidden="true">·</span>
          <span translate="no">{activeSource.article_id}</span>
          {activeSource.published_at && (
            <>
              <span aria-hidden="true">·</span>
              <span>{formatDateTime(activeSource.published_at)}</span>
            </>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        className="sentences-scroll"
        data-testid={`source-${activeSource.article_id}`}
      >
        {activeSource.source_expired ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div className="warning-row" role="status">
              <Clock size={15} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
              <span>
                Toàn văn câu nguồn đã hết hạn lưu trữ theo chính sách TTL. Trích dẫn bằng chứng gốc
                đi kèm nhận định vẫn được giữ lại bên dưới:
              </span>
            </div>
            {expiredQuotes.length > 0 ? (
              expiredQuotes.map((quote, idx) => (
                <blockquote key={`exp-${idx}`} className="contra-quote">
                  “{quote}”
                </blockquote>
              ))
            ) : (
              <p className="feed-desc">
                Hãy bấm vào một thẻ trích dẫn ở cột bản tin để xem nguyên văn trích dẫn bằng chứng.
              </p>
            )}
          </div>
        ) : (
          activeSource.source_sentences.map((sentence) => {
            const isActive =
              activeCitation !== null &&
              activeCitation.articleId === activeSource.article_id &&
              activeCitation.sentenceId === sentence.sentence_id;

            const activeCls = isActive
              ? activeCitation.verdict === "contradicted"
                ? " is-contra-active cite-pulse"
                : " is-active cite-pulse"
              : "";

            return (
              <div
                key={`${activeSource.article_id}-${sentence.sentence_id}-${isActive ? activeCitation.nonce : "idle"}`}
                data-source-id={activeSource.article_id}
                data-sentence-id={sentence.sentence_id}
                data-active={isActive ? "true" : undefined}
                aria-current={isActive ? "true" : undefined}
                className={`sentence-row${activeCls}`}
              >
                <span className="sentence-id-tag" translate="no">
                  #{sentence.sentence_id}
                </span>
                <p className="sentence-text">
                  <SafeHighlight text={sentence.text} keywords={highlightKeywords} />
                </p>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
