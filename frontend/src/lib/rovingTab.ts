import type { KeyboardEvent } from "react";

export function getNextTabIndex(
  key: string,
  currentIndex: number,
  total: number,
): number | null {
  if (total <= 0) {
    return null;
  }
  switch (key) {
    case "ArrowRight":
      return (currentIndex + 1) % total;
    case "ArrowLeft":
      return (currentIndex - 1 + total) % total;
    case "Home":
      return 0;
    case "End":
      return total - 1;
    default:
      return null;
  }
}

export function handleRovingTabKeyDown(
  event: KeyboardEvent<HTMLButtonElement>,
  currentIndex: number,
  total: number,
  onSelectIndex: (nextIndex: number) => void,
): void {
  const nextIndex = getNextTabIndex(event.key, currentIndex, total);
  if (nextIndex === null) {
    return;
  }
  event.preventDefault();
  onSelectIndex(nextIndex);
  const tablist = event.currentTarget.closest('[role="tablist"]');
  const tabs = tablist?.querySelectorAll<HTMLElement>('[role="tab"]');
  tabs?.[nextIndex]?.focus();
}
