import { BookOpen, Clock, ExternalLink, FileText, Globe, Upload } from "lucide-react";
import { useEffect, useRef } from "react";
import type { OriginType, SourceView } from "../api/types.ts";
import { ORIGIN_LABELS, formatDateTime } from "../lib/messages.ts";
import { handleRovingTabKeyDown } from "../lib/rovingTab.ts";
import { safeHttpUrl } from "../lib/urls.ts";
import type { ActiveCitation } from "./DigestItemCard.tsx";

interface SourcePaneProps {
  sources: SourceView[];
  selectedArticleId: string | null;
  onSelectArticle: (articleId: string) => void;
  activeCitation: ActiveCitation | null;
  fallbackQuotesByArticle: Record<string, string[]>;
}

function OriginBadge({ origin }: { origin: OriginType | null }) {
  if (!origin) {
    return null;
  }
  return (
    <span className="inline-flex items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 text-xs font-medium text-ink-muted">
      {origin === "upload" && <Upload className="h-3 w-3" aria-hidden="true" />}
      {origin === "paste" && <FileText className="h-3 w-3" aria-hidden="true" />}
      {origin === "web" && <Globe className="h-3 w-3" aria-hidden="true" />}
      <span>{ORIGIN_LABELS[origin]}</span>
    </span>
  );
}

export function SourcePane({
  sources,
  selectedArticleId,
  onSelectArticle,
  activeCitation,
  fallbackQuotesByArticle,
}: SourcePaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tablistRef = useRef<HTMLDivElement>(null);

  const activeSource =
    sources.find((item) => item.article_id === selectedArticleId) ?? sources[0] ?? null;

  useEffect(() => {
    const list = tablistRef.current;
    const activeTabEl = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !activeTabEl) {
      return;
    }
    const elTop = activeTabEl.offsetTop;
    const elBottom = elTop + activeTabEl.offsetHeight;
    if (elTop < list.scrollTop) {
      list.scrollTop = elTop;
    } else if (elBottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = elBottom - list.clientHeight;
    }
  }, [activeSource?.article_id]);

  useEffect(() => {
    if (!activeCitation || !activeSource) {
      return;
    }
    if (activeSource.article_id !== activeCitation.articleId || activeSource.source_expired) {
      return;
    }
    const root = containerRef.current;
    if (!root) {
      return;
    }
    const selector = `[data-sentence-id="${activeCitation.sentenceId}"]`;
    const target = root.querySelector<HTMLElement>(selector);
    if (!target || typeof target.scrollIntoView !== "function") {
      return;
    }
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
        aria-label="Nguồn đối chiếu"
        className="rounded-lg border border-border bg-surface p-6 text-center text-sm text-ink-muted"
      >
        <BookOpen className="mx-auto h-6 w-6 text-ink-muted/70" aria-hidden="true" />
        <p className="mt-2">Chưa có tài liệu nguồn nào để hiển thị.</p>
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
      aria-label="Nguồn đối chiếu"
      className="flex flex-col rounded-lg border border-border bg-surface lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)]"
    >
      {/* Header + source selector */}
      <div className="shrink-0 border-b border-border px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-accent" aria-hidden="true" />
            <h3 className="font-serif text-base font-semibold text-ink">Nguồn đối chiếu</h3>
          </div>
          <span className="font-mono text-xs tabular-nums text-ink-muted">
            {sources.length} nguồn
          </span>
        </div>

        {sources.length > 1 && (
          <div
            ref={tablistRef}
            role="tablist"
            aria-label="Chọn bài viết nguồn"
            className="relative mt-2.5 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto p-0.5 pr-1 sm:max-h-24"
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
                  onClick={() => onSelectArticle(src.article_id)}
                  onKeyDown={(event) =>
                    handleRovingTabKeyDown(event, index, sources.length, (nextIndex) => {
                      const nextSource = sources[nextIndex];
                      if (nextSource) {
                        onSelectArticle(nextSource.article_id);
                      }
                    })
                  }
                  className={`inline-flex min-h-[44px] min-w-[44px] max-w-full items-center gap-1.5 overflow-hidden rounded border px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 sm:min-h-[36px] sm:py-1 ${
                    selected
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-border bg-bg text-ink-muted hover:text-ink"
                  }`}
                >
                  <span className="min-w-0 max-w-[140px] truncate sm:max-w-[160px]">
                    {src.title || src.source || src.article_id}
                  </span>
                  <span className="shrink-0 font-mono text-[11px]" translate="no">
                    {src.article_id}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Active source metadata + sentences */}
      <div
        ref={containerRef}
        data-testid={`source-${activeSource.article_id}`}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <div className="space-y-2 border-b border-border pb-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <OriginBadge origin={activeSource.origin_type} />
            <span
              className="rounded border border-border bg-bg px-2 py-0.5 font-mono text-xs text-ink-muted"
              translate="no"
            >
              {activeSource.article_id}
            </span>
            {activeSource.published_at && (
              <span className="text-xs text-ink-muted">
                {formatDateTime(activeSource.published_at)}
              </span>
            )}
          </div>

          <h4 className="font-serif text-base leading-snug font-semibold text-pretty text-ink [overflow-wrap:anywhere]">
            {activeSource.title || activeSource.source || "Tài liệu nguồn"}
          </h4>

          <div className="text-xs text-ink-muted">
            {safeHref ? (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 break-all font-medium text-accent underline-offset-2 hover:underline"
              >
                <span>{activeSource.source || safeHref}</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </a>
            ) : (
              <span className="[overflow-wrap:anywhere]">{activeSource.source || "Văn bản không có URL web"}</span>
            )}
          </div>
        </div>

        {activeSource.source_expired ? (
          <div className="mt-4 space-y-3">
            <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-bg px-3.5 py-3 text-xs leading-relaxed text-warning">
              <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                Toàn văn câu nguồn đã hết hạn lưu trữ theo chính sách TTL. Trích dẫn bằng chứng gốc
                đi kèm nhận định vẫn được giữ lại bên dưới:
              </p>
            </div>
            {expiredQuotes.length > 0 ? (
              <div className="space-y-2">
                {expiredQuotes.map((quote, idx) => (
                  <blockquote
                    key={`expired-quote-${idx}`}
                    className="rounded-md border border-border bg-bg px-3.5 py-2.5 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]"
                  >
                    “{quote}”
                  </blockquote>
                ))}
              </div>
            ) : (
              <p className="text-xs text-ink-muted">
                Hãy bấm vào một thẻ trích dẫn ở cột bản tin để xem nguyên văn trích dẫn bằng chứng.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-3.5 space-y-1.5">
            <p className="text-xs text-ink-muted">
              Danh sách câu nguồn đánh chỉ mục từ <span className="font-mono">0</span> (
              <span className="font-mono tabular-nums">
                {activeSource.source_sentences.length}
              </span>{" "}
              câu). Bấm vào bất kỳ thẻ trích dẫn nào để nhảy tới câu tương ứng.
            </p>

            <ol className="mt-2 space-y-1.5">
              {activeSource.source_sentences.map((sentence) => {
                const isActive =
                  activeCitation !== null &&
                  activeCitation.articleId === activeSource.article_id &&
                  activeCitation.sentenceId === sentence.sentence_id;

                const activeClasses = isActive
                  ? activeCitation.verdict === "contradicted"
                    ? "border-contradicted-border bg-contradicted-bg ring-1 ring-contradicted/30 citation-flash-contradicted"
                    : "border-supported-border bg-supported-bg ring-1 ring-supported/30 citation-flash-supported"
                  : "border-transparent bg-bg/40 hover:border-border";

                return (
                  <li
                    key={`${activeSource.article_id}-${sentence.sentence_id}-${isActive ? activeCitation.nonce : "idle"}`}
                    data-sentence-id={sentence.sentence_id}
                    data-active={isActive ? "true" : undefined}
                    aria-current={isActive ? "true" : undefined}
                    className={`flex items-baseline gap-2.5 rounded-md border px-3 py-2 text-sm leading-relaxed text-ink transition-colors duration-200 ${activeClasses}`}
                  >
                    <span
                      className={`shrink-0 font-mono text-xs tabular-nums ${
                        isActive
                          ? activeCitation.verdict === "contradicted"
                            ? "font-semibold text-contradicted"
                            : "font-semibold text-supported"
                          : "text-ink-muted"
                      }`}
                      translate="no"
                    >
                      #{sentence.sentence_id}
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{sentence.text}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </div>
    </aside>
  );
}
