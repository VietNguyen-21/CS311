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
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const initializedRef = useRef(false);
  const [indicatorStyle, setIndicatorStyle] = useState<{
    x: number;
    w: number;
    visible: boolean;
    immediate: boolean;
  }>({ x: 0, w: 0, visible: false, immediate: true });

  const syncIndicator = useCallback(
    (immediate: boolean) => {
      const btn = btnRefs.current[value];
      if (!btn || btn.offsetWidth === 0) {
        return;
      }
      setIndicatorStyle({
        x: btn.offsetLeft,
        w: btn.offsetWidth,
        visible: true,
        immediate,
      });
    },
    [value],
  );

  useLayoutEffect(() => {
    const immediate = !initializedRef.current;
    syncIndicator(immediate);
    if (immediate) {
      initializedRef.current = true;
    }
  }, [syncIndicator, items]);

  useEffect(() => {
    const handleResize = () => syncIndicator(true);
    window.addEventListener("resize", handleResize);
    const bar = barRef.current;
    let observer: ResizeObserver | null = null;
    if (bar && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => syncIndicator(true));
      observer.observe(bar);
    }
    return () => {
      window.removeEventListener("resize", handleResize);
      observer?.disconnect();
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
            ref={(node) => {
              btnRefs.current[item.id] = node;
            }}
            type="button"
            role="tab"
            tabIndex={active ? 0 : -1}
            aria-selected={active}
            data-testid={item.testId}
            className={`subtab-btn${active ? " active" : ""}`}
            onClick={() => onChange(item.id)}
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
