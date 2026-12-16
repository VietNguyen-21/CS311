import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { handleRovingTabKeyDown } from "../lib/rovingTab.ts";

export interface SlidingTabItem<T extends string> {
  id: T;
  label: string;
  testId?: string;
}

interface SlidingTabsProps<T extends string> {
  items: readonly SlidingTabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  testId?: string;
}

/**
 * Direct-sliding horizontal tab bar: indicator translates directly from current tab
 * to target tab via transform3d without ever resetting to index 0, with roving tabindex.
 */
export function SlidingTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  testId,
}: SlidingTabsProps<T>) {
  const barRef = useRef<HTMLDivElement>(null);
  const initializedRef = useRef(false);
  const [indicatorStyle, setIndicatorStyle] = useState<{
    x: number;
    w: number;
    visible: boolean;
    immediate: boolean;
  }>({ x: 0, w: 0, visible: false, immediate: true });

  const revealTab = useCallback((btn: HTMLElement | null) => {
    const bar = barRef.current;
    if (!bar || !btn) {
      return;
    }
    const pad = 4;
    const elLeft = btn.offsetLeft;
    const elRight = elLeft + btn.offsetWidth;
    if (elLeft - pad < bar.scrollLeft) {
      bar.scrollLeft = Math.max(0, elLeft - pad);
    } else if (elRight + pad > bar.scrollLeft + bar.clientWidth) {
      bar.scrollLeft = elRight + pad - bar.clientWidth;
    }
  }, []);

  const syncIndicator = useCallback(
    (immediate: boolean, shouldReveal = false) => {
      const btn = barRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      if (!btn || btn.offsetWidth === 0) {
        return;
      }
      if (shouldReveal) {
        revealTab(btn);
      }
      const x = btn.offsetLeft;
      const w = btn.offsetWidth;
      setIndicatorStyle((prev) => prev.visible && prev.x === x && prev.w === w
        ? prev
        : { x, w, visible: true, immediate });
    },
    [revealTab],
  );

  useLayoutEffect(() => {
    const immediate = !initializedRef.current;
    syncIndicator(immediate, true);
    if (immediate) {
      initializedRef.current = true;
    }
  }, [syncIndicator, items, value]);

  useEffect(() => {
    let disposed = false;
    const handleResize = () => syncIndicator(true, false);
    window.addEventListener("resize", handleResize);
    const bar = barRef.current;
    let observer: ResizeObserver | null = null;
    if (bar && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => syncIndicator(true, false));
      observer.observe(bar);
    }
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const handleFonts = () => {
      if (!disposed) {
        syncIndicator(true, true);
      }
    };
    void fonts?.ready?.then(handleFonts);
    fonts?.addEventListener?.("loadingdone", handleFonts);
    return () => {
      disposed = true;
      window.removeEventListener("resize", handleResize);
      observer?.disconnect();
      fonts?.removeEventListener?.("loadingdone", handleFonts);
    };
  }, [syncIndicator]);

  return (
    <div
      ref={barRef}
      className="subtab-bar"
      role="tablist"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      <div
        className={`subtab-indicator${indicatorStyle.immediate ? " no-transition" : ""}`}
        aria-hidden="true"
        style={{
          opacity: indicatorStyle.visible ? 1 : 0,
          width: `${indicatorStyle.w}px`,
          transform: `translate3d(${indicatorStyle.x}px, 0, 0)`,
        }}
      />
      {items.map((item, index) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            tabIndex={active ? 0 : -1}
            aria-selected={active}
            data-testid={item.testId}
            className={`subtab-btn${active ? " active" : ""}`}
            onClick={() => onChange(item.id)}
            onFocus={(event) => revealTab(event.currentTarget)}
            onKeyDown={(event) =>
              handleRovingTabKeyDown(event, index, items.length, (nextIndex) => {
                const next = items[nextIndex];
                if (next) {
                  onChange(next.id);
                }
              })
            }
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
