import { ChevronDown, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

interface FilterChipsProps {
  children: ReactNode;
  interests: readonly string[];
  excludes: readonly string[];
  onRemoveInterest: (index: number) => void;
  onRemoveExclude: (index: number) => void;
}

interface ChipLayout {
  firstRowCount: number;
  firstRowHeight: number;
  fullHeight: number;
}

export function FilterChips({
  children, interests, excludes, onRemoveInterest, onRemoveExclude,
}: FilterChipsProps) {
  const [expanded, setExpanded] = useState(false);
  const [layout, setLayout] = useState<ChipLayout | null>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const total = interests.length + excludes.length;

  useLayoutEffect(() => {
    const flow = flowRef.current;
    if (!flow || total === 0) {
      setLayout(null);
      return;
    }
    let disposed = false;
    const chips = Array.from(flow.children);
    const measure = () => {
      if (disposed) return;
      // Measure untransformed layout offsets so a hidden chip's translateY never pins it to row 2.
      const bounds = flow.getBoundingClientRect();
      const firstChip = chips[0];
      const useLayoutOffsets =
        firstChip instanceof HTMLElement && firstChip.offsetHeight > 0;
      const firstTop = useLayoutOffsets ? firstChip.offsetTop : bounds.top;
      let firstRowCount = 0;
      let firstRowHeight = 0;
      for (const chip of chips) {
        const row = chip.getBoundingClientRect();
        const topDelta =
          useLayoutOffsets && chip instanceof HTMLElement
            ? chip.offsetTop - firstTop
            : row.top - firstTop;
        if (topDelta > (useLayoutOffsets ? 1 : 0.5)) break;
        firstRowCount += 1;
        const chipHeight = useLayoutOffsets ? row.height : row.bottom - bounds.top;
        firstRowHeight = Math.max(firstRowHeight, chipHeight);
      }
      const fullHeight = bounds.height;
      setLayout((previous) =>
        previous?.firstRowCount === firstRowCount &&
        previous.firstRowHeight === firstRowHeight &&
        previous.fullHeight === fullHeight
          ? previous
          : { firstRowCount, firstRowHeight, fullHeight },
      );
    };
    measure();

    const rafId =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(measure)
        : null;
    if (typeof window !== "undefined") {
      window.addEventListener("resize", measure);
    }

    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const handleFonts = () => measure();
    void fonts?.ready?.then(handleFonts);
    fonts?.addEventListener?.("loadingdone", handleFonts);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(flow);
      for (const chip of chips) observer.observe(chip);
    }

    return () => {
      disposed = true;
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", measure);
      }
      fonts?.removeEventListener?.("loadingdone", handleFonts);
      observer?.disconnect();
    };
  }, [interests, excludes, total]);

  const firstRowCount = layout?.firstRowCount ?? total;
  const hiddenCount = Math.max(0, total - firstRowCount);
  const showAll = expanded || hiddenCount === 0;
  const height = total > 0 && layout
    ? (showAll ? layout.fullHeight : layout.firstRowHeight)
    : undefined;

  const renderChip = (tag: string, excluded: boolean, index: number) => (
    <span
      key={`${index}-${tag}`}
      className={excluded ? "topic-chip exclude" : "topic-chip"}
      inert={!showAll && index >= firstRowCount}
    >
      <span className="topic-chip-label" title={tag}>{excluded ? "− " : ""}{tag}</span>
      <button
        type="button"
        className="topic-chip-remove"
        aria-label={(excluded ? "Gỡ từ khóa loại trừ " : "Gỡ chủ đề quan tâm ") + tag}
        onClick={() => excluded ? onRemoveExclude(index - interests.length) : onRemoveInterest(index)}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </span>
  );

  return (
    <>
      <div className="filter-bar-head">
        {children}
        {hiddenCount > 0 && (
          <button
            type="button"
            className="chips-toggle-btn"
            data-testid="toggle-filter-chips-btn"
            aria-label={expanded ? "Thu gọn thẻ lọc" : "Hiện thêm " + hiddenCount + " thẻ lọc"}
            aria-expanded={expanded}
            aria-controls="chips-collapse-box"
            onClick={() => setExpanded((previous) => !previous)}
          >
            <span>{expanded ? "Thu gọn" : "+" + hiddenCount}</span>
            <ChevronDown size={14} className="chips-toggle-chevron" aria-hidden="true" />
          </button>
        )}
      </div>
      <div
        id="chips-collapse-box"
        data-testid="filter-chips-box"
        className="chips-collapse-box"
        style={{ height }}
      >
        <div ref={flowRef} className="active-chips-flow">
          {interests.map((tag, index) => renderChip(tag, false, index))}
          {excludes.map((tag, index) => renderChip(tag, true, interests.length + index))}
          {total === 0 && (
            <span className="feed-domain">
              Chưa chọn bộ lọc nào — vui lòng chọn ít nhất 1 chủ đề quan tâm trước khi tổng hợp.
            </span>
          )}
        </div>
      </div>
    </>
  );
}
