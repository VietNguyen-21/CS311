import { SlidersHorizontal } from "lucide-react";
import type { RefObject } from "react";
import type { DiscoverTopic } from "../api/types.ts";
import { DISCOVER_TOPIC_PILLS } from "../lib/discover.ts";
import { handleRovingTabKeyDown } from "../lib/rovingTab.ts";

interface TopicPillsBarProps {
  activeTopic: DiscoverTopic;
  hasCustomFilters: boolean;
  personalizeBtnRef?: RefObject<HTMLButtonElement | null>;
  onSelectTopic: (topic: DiscoverTopic) => void;
  onOpenPersonalize: (trigger?: HTMLElement | null) => void;
}

export function TopicPillsBar({
  activeTopic,
  hasCustomFilters,
  personalizeBtnRef,
  onSelectTopic,
  onOpenPersonalize,
}: TopicPillsBarProps) {
  return (
    <div className="topic-pills-row" data-testid="topic-pills-row">
      <div
        className="topic-pills-scroll"
        role="tablist"
        aria-label="Chủ đề khám phá"
        data-testid="topic-pills-bar"
      >
        {DISCOVER_TOPIC_PILLS.map((pill, index) => {
          const selected = pill.id === activeTopic;
          return (
            <button
              key={pill.id}
              type="button"
              role="tab"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              data-testid={pill.testId}
              className={`topic-pill${selected ? " active" : ""}`}
              onClick={() => onSelectTopic(pill.id)}
              onKeyDown={(event) =>
                handleRovingTabKeyDown(event, index, DISCOVER_TOPIC_PILLS.length, (nextIndex) => {
                  const next = DISCOVER_TOPIC_PILLS[nextIndex];
                  if (next) {
                    onSelectTopic(next.id);
                  }
                })
              }
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      <button
        ref={personalizeBtnRef}
        type="button"
        className="btn btn-sm personalize-trigger-btn"
        data-testid="personalize-btn"
        aria-label="Mở bảng tùy chỉnh Khám phá"
        onClick={(event) => onOpenPersonalize(event.currentTarget)}
      >
        <SlidersHorizontal size={14} aria-hidden="true" />
        <span>Tùy chỉnh</span>
        {hasCustomFilters && <span className="custom-filter-dot" aria-hidden="true" />}
      </button>
    </div>
  );
}
