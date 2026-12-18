import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DigestItemCard } from "../src/components/DigestItemCard.tsx";
import { DiscoverCard } from "../src/components/DiscoverCard.tsx";
import { ExportToolbar } from "../src/components/ExportToolbar.tsx";
import { FilterChips } from "../src/components/FilterChips.tsx";
import { InputComposer } from "../src/components/InputComposer.tsx";
import { PipelineStepper } from "../src/components/PipelineStepper.tsx";
import { SourcePane } from "../src/components/SourcePane.tsx";
import { SplitWorkbench } from "../src/components/SplitWorkbench.tsx";
import { TopicPillsBar } from "../src/components/TopicPillsBar.tsx";
import { createInitialRunState } from "../src/lib/pipelineState.ts";
import type { PipelineRunState } from "../src/lib/pipelineState.ts";
import { makeDiscoverCards, makeManySourcesResult, makeResult } from "./fixtures.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const noop = () => {};

it("shows the first chip row and makes the remaining chips available on expansion", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".active-chips-flow")) return new DOMRect(0, 0, 250, 71);
    if (this.matches(".topic-chip")) {
      return new DOMRect(0, this.matches(":nth-child(3)") ? 39 : 0, 100, 32);
    }
    return new DOMRect();
  });
  render(
    <FilterChips
      interests={["RAG", "LLM"]}
      excludes={["quảng cáo"]}
      onRemoveInterest={noop}
      onRemoveExclude={noop}
    >
      <span>Thẻ đang áp dụng</span>
    </FilterChips>,
  );
  const chips = screen.getByTestId("filter-chips-box");
  const toggle = screen.getByTestId("toggle-filter-chips-btn");
  const first = screen.getByText("RAG").closest(".topic-chip")!;
  const last = screen.getByText("− quảng cáo").closest(".topic-chip")!;
  expect(chips.style.height).toBe("32px");
  expect(toggle.textContent).toBe("+1");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(first.hasAttribute("inert")).toBe(false);
  expect(last.hasAttribute("inert")).toBe(true);

  fireEvent.click(toggle);
  expect(chips.style.height).toBe("71px");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(last.hasAttribute("inert")).toBe(false);

  fireEvent.click(toggle);
  expect(chips.style.height).toBe("32px");
  expect(toggle.textContent).toBe("+1");
  expect(last.hasAttribute("inert")).toBe(true);
});

it("re-measures chip row after document.fonts.ready resolves (FE-29)", async () => {
  let fontsLoaded = false;
  let resolveFonts!: () => void;
  const ready = new Promise<void>((resolve) => { resolveFonts = resolve; });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready },
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".active-chips-flow")) return new DOMRect(0, 0, 250, fontsLoaded ? 110 : 71);
    if (this.matches(".topic-chip")) {
      if (this.matches(":nth-child(1)")) return new DOMRect(0, 0, 120, 32);
      if (this.matches(":nth-child(2)")) return new DOMRect(0, fontsLoaded ? 39 : 0, 140, 32);
      return new DOMRect(0, fontsLoaded ? 78 : 39, 100, 32);
    }
    return new DOMRect();
  });

  render(
    <FilterChips
      interests={["RAG", "LLM"]}
      excludes={["quảng cáo"]}
      onRemoveInterest={noop}
      onRemoveExclude={noop}
    >
      <span>Thẻ đang áp dụng</span>
    </FilterChips>,
  );

  const second = screen.getByText("LLM").closest(".topic-chip")!;
  expect(screen.getByTestId("toggle-filter-chips-btn").textContent).toBe("+1");
  expect(second.hasAttribute("inert")).toBe(false);

  fontsLoaded = true;
  resolveFonts();
  await ready;
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(screen.getByTestId("toggle-filter-chips-btn").textContent).toBe("+2");
  expect(second.hasAttribute("inert")).toBe(true);
});

it("measures chip rows using untransformed layout offsets when available width grows (FE-43)", () => {
  let wide = false;
  const callbacks: ResizeObserverCallback[] = [];
  class MockResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      callbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", MockResizeObserver);

  const offsetTopSpy = vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".topic-chip")) {
      return !wide && this.matches(":nth-child(3)") ? 39 : 0;
    }
    return 0;
  });
  const offsetHeightSpy = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".topic-chip")) return 32;
    if (this.matches(".active-chips-flow")) return wide ? 32 : 71;
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".active-chips-flow")) return new DOMRect(0, 0, wide ? 420 : 250, wide ? 32 : 71);
    if (this.matches(".topic-chip")) {
      const layoutTop = !wide && this.matches(":nth-child(3)") ? 39 : 0;
      const transformOffset = this.hasAttribute("inert") ? 6 : 0;
      return new DOMRect(0, layoutTop + transformOffset, 100, 32);
    }
    return new DOMRect();
  });

  render(
    <FilterChips
      interests={["RAG", "LLM"]}
      excludes={["quảng cáo"]}
      onRemoveInterest={noop}
      onRemoveExclude={noop}
    >
      <span>Thẻ đang áp dụng</span>
    </FilterChips>,
  );

  const third = screen.getByText("− quảng cáo").closest(".topic-chip")!;
  expect(screen.getByTestId("toggle-filter-chips-btn").textContent).toBe("+1");
  expect(third.hasAttribute("inert")).toBe(true);

  wide = true;
  act(() => {
    for (const cb of callbacks) cb([], {} as ResizeObserver);
  });

  expect(screen.queryByTestId("toggle-filter-chips-btn")).toBeNull();
  expect(third.hasAttribute("inert")).toBe(false);
  expect(screen.getByTestId("filter-chips-box").style.height).toBe("32px");

  offsetTopSpy.mockRestore();
  offsetHeightSpy.mockRestore();
});

it("renders DiscoverCard featured fallback metadata when keywords are empty and safely highlights titles", () => {
  const allCard = {
    ...makeDiscoverCards("all")[0],
    title: "<script>alert(1)</script> Đánh giá RAG",
    matched_keywords: ["RAG"],
    matched_clusters: [],
  };
  const { container } = render(
    <DiscoverCard
      card={allCard}
      variant="featured"
      selected={false}
      onToggleSelect={noop}
      onVerifySingle={noop}
    />,
  );
  expect(container.querySelectorAll("script")).toHaveLength(0);
  expect(container.querySelector("mark")?.textContent).toBe("RAG");

  cleanup();
  const emptyKwCard = makeDiscoverCards("all")[0];
  render(
    <DiscoverCard
      card={emptyKwCard}
      variant="featured"
      selected={false}
      onToggleSelect={noop}
      onVerifySingle={noop}
    />,
  );
  expect(screen.getByTestId("discover-featured-fallback-meta")).toBeTruthy();
  expect(screen.queryByText("Cụm chủ đề khớp")).toBeNull();
});

it("supports roving tabindex keyboard navigation on TopicPillsBar", () => {
  const onSelectTopic = vi.fn();
  render(
    <TopicPillsBar
      activeTopic="for_you"
      hasCustomFilters={false}
      onSelectTopic={onSelectTopic}
      onOpenPersonalize={noop}
    />,
  );
  const pills = within(screen.getByTestId("topic-pills-bar")).getAllByRole("tab");
  expect(pills).toHaveLength(7);
  expect(pills.map((el) => el.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1]);
  pills[0].focus();
  fireEvent.keyDown(pills[0], { key: "ArrowRight" });
  expect(onSelectTopic).toHaveBeenCalledWith("all");
  fireEvent.keyDown(pills[0], { key: "End" });
  expect(onSelectTopic).toHaveBeenCalledWith("arxiv");
});

it("renders markup in titles, summaries and keywords as text and marks literal Unicode matches", () => {
  const script = "<script>alert(1)</script>";
  const image = "<img src=x onerror=alert(1)>";
  const title = `C++ | ${script} | (.*) | ${image}`;
  const summary = `GPT-4.1 | MÔ HÌNH NGÔN NGỮ | ${image} | ${script} | gpt-4X1`;
  const item = {
    ...makeResult().items[0],
    title, summary, translation: summary,
    matched_keywords: [script, image, "c++", "gpt-4.1", "(.*)", "mô hình ngôn ngữ"],
  };
  const { container } = render(
    <DigestItemCard item={item} originType="paste" verifiedRun activeCitation={null} onSelectCitation={noop} />,
  );
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(title);
  expect(screen.getByText((_text, element) =>
    element?.classList.contains("claim-text") === true && element.textContent === summary,
  )).toBeTruthy();
  expect(container.querySelectorAll("script, img")).toHaveLength(0);
  expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
    "C++", script, "(.*)", image, "GPT-4.1", "MÔ HÌNH NGÔN NGỮ", image, script,
  ]);
});

it.each([
  ["javascript:alert(1)", false],
  ["data:text/html,hello", false],
  ["veribrief://paste/a_1", false],
  ["https://example.com/brief", true],
])("renders safe links in both panes for %s", (url, linkAllowed) => {
  const result = makeResult();
  const item = { ...result.items[0], url };
  const source = { ...result.sources[0], url };
  const { container } = render(
    <>
      <DigestItemCard item={item} originType="paste" verifiedRun activeCitation={null} onSelectCitation={noop} />
      <SourcePane sources={[source]} selectedArticleId={source.article_id} onSelectArticle={noop}
        activeCitation={null} fallbackQuotesByArticle={{}} />
    </>,
  );
  const links = container.querySelectorAll("a");
  expect(links).toHaveLength(linkAllowed ? 2 : 0);
  for (const link of links) {
    expect(link.getAttribute("href")).toBe(url);
    expect(link.rel).toBe("noopener noreferrer");
    expect(link.target).toBe("_blank");
  }
});

it("disables every v2 export button for unverified results", () => {
  render(<ExportToolbar result={{ ...makeResult(), verified: false, export_markdown: "" }} />);
  const buttons = screen.getAllByRole<HTMLButtonElement>("button");
  expect(buttons.map((button) => button.dataset.testid)).toEqual([
    "export-copy-md", "export-download-md", "export-download-json",
  ]);
  expect(buttons.every((button) => button.disabled)).toBe(true);
  expect(screen.getByTestId("export-copy-md").title).toMatch(/chưa qua kiểm chứng/);
});

it("passes the server Markdown verbatim to the clipboard API", async () => {
  const result = makeResult();
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.defineProperty(Object.create(navigator), "clipboard", {
    value: { writeText },
  });
  vi.stubGlobal("navigator", clipboard);
  render(<ExportToolbar result={result} />);
  fireEvent.click(screen.getByRole("button", { name: "Sao chép Markdown" }));
  await screen.findByText("Đã sao chép");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(result.export_markdown);
});

it("deduplicates, consolidates, and localizes real Local API warnings without warningwarning (FE-06)", () => {
  const state: PipelineRunState = {
    ...createInitialRunState(),
    phase: "completed",
    runId: "run_real_warn",
    runMode: "local",
    warnings: [
      {
        id: "1-content_too_short",
        code: "content_too_short",
        message: "Skipped article text shorter than 30 characters.",
        stage: "ingest",
      },
      {
        id: "2-warning",
        code: "warning",
        message:
          "Local verification checks exact source consistency and abstains on paraphrases; it is not an independent truth detector.",
        stage: null,
      },
      {
        id: "3-translation_requires_byok",
        code: "translation_requires_byok",
        message: "Vietnamese translation needs an LLM API key. English text was retained.",
        stage: "finalize",
      },
      {
        id: "4-warning",
        code: "warning",
        message: "Custom backend notice.",
        stage: "load",
      },
    ],
    result: {
      ...makeResult(),
      warnings: [
        "Skipped article text shorter than 30 characters.",
        "Vietnamese translation needs an LLM API key. English text was retained.",
        "Local verification checks exact source consistency and abstains on paraphrases; it is not an independent truth detector.",
        "Vietnamese translation requires an LLM API key; English source-checked text retained.",
        "Custom backend notice.",
        "Unrecognized result warning.",
        "Skipped 3 articles with unsafe source URLs.",
        "Cross-encoder ranks/deduplicates only. Claims are verified separately by local.",
      ],
    },
  };

  render(<PipelineStepper state={state} />);
  const warningSection = screen.getByTestId("stepper-warnings");
  const rows = within(warningSection).getAllByRole("status");
  expect(rows).toHaveLength(5);
  expect(warningSection?.textContent).toContain("Cảnh báo (5)");
  expect(warningSection?.textContent).not.toContain("warningwarning");
  expect(warningSection?.textContent).not.toContain("Local verification checks exact source consistency");

  const noticeSection = screen.getByTestId("stepper-notices");
  expect(noticeSection.getAttribute("aria-label")).toBeNull();
  const noticeList = within(noticeSection).getByRole("list", {
    name: "Lưu ý trong quá trình chạy",
  });
  const noticeItems = within(noticeList).getAllByRole("listitem");
  expect(noticeItems).toHaveLength(2);
  const noticeRows = noticeItems.map((item) => within(item).getByRole("note"));
  expect(noticeRows).toHaveLength(2);
  expect(noticeSection?.textContent).toContain("Lưu ý (2)");

  // Real Local strings localized to Vietnamese and standing disclaimers separated into notices
  const rowTexts = rows.map((row) => row.textContent ?? "");
  const noticeTexts = noticeRows.map((row) => row.textContent ?? "");
  expect(noticeTexts.filter((t) => t.includes("translation_requires_byok"))).toHaveLength(1);
  expect(noticeTexts.filter((t) => t.includes("Kiểm chứng Local"))).toHaveLength(1);
  expect(noticeSection?.textContent).not.toContain("Local verification checks exact source consistency");
  expect(rowTexts.some((t) => t.includes("Đã bỏ qua 3 bài viết"))).toBe(true);
  expect(rowTexts.some((t) => t.includes("cross-encoder"))).toBe(true);

  // Unknown text rendered once with one code badge
  const customRow = rows.find((row) => row.textContent?.includes("Custom backend notice."));
  expect(customRow).toBeTruthy();
  expect(customRow?.textContent?.match(/Custom backend notice\./g)).toHaveLength(1);
  expect(customRow?.querySelectorAll(".font-mono")).toHaveLength(1);

  const resultOnlyRow = rows.find((row) => row.textContent?.includes("Unrecognized result warning."));
  expect(resultOnlyRow).toBeTruthy();
  expect(resultOnlyRow?.textContent?.match(/Unrecognized result warning\./g)).toHaveLength(1);
  expect(resultOnlyRow?.querySelectorAll(".font-mono")).toHaveLength(1);
});

it("renders supplementary_translation only as a neutral notice without a yellow warning block (P7-09)", () => {
  const state: PipelineRunState = {
    ...createInitialRunState(),
    phase: "completed",
    runId: "run_notice_only",
    runMode: "byok",
    warnings: [],
    result: {
      ...makeResult(),
      warnings: [
        "Vietnamese translation is supplementary and has not received an independent bilingual verification.",
      ],
    },
  };

  render(<PipelineStepper state={state} />);
  expect(screen.queryByTestId("stepper-warnings")).toBeNull();

  const noticeSection = screen.getByTestId("stepper-notices");
  expect(noticeSection.textContent).toContain("Lưu ý (1)");
  expect(noticeSection.getAttribute("aria-label")).toBeNull();
  const noticeList = within(noticeSection).getByRole("list", {
    name: "Lưu ý trong quá trình chạy",
  });
  const noticeItems = within(noticeList).getAllByRole("listitem");
  expect(noticeItems).toHaveLength(1);
  const noticeNote = within(noticeItems[0]).getByRole("note");
  expect(noticeNote.tagName).not.toBe("LI");
  expect(noticeNote.textContent).toContain(
    "Bản dịch tiếng Việt chỉ mang tính bổ trợ và chưa qua bước kiểm chứng song ngữ độc lập.",
  );
});

it("partitions mixed fetch_failed warning and local_verification notice into separate blocks (P7-09)", () => {
  const state: PipelineRunState = {
    ...createInitialRunState(),
    phase: "completed",
    runId: "run_mixed_warn_notice",
    runMode: "local",
    warnings: [
      {
        id: "1-fetch_failed",
        code: "fetch_failed",
        message: "The resource could not be fetched.",
        stage: "ingest",
      },
    ],
    result: {
      ...makeResult(),
      warnings: [
        "Local verification checks exact source consistency and abstains on paraphrases; it is not an independent truth detector.",
      ],
    },
  };

  render(<PipelineStepper state={state} />);
  const warningSection = screen.getByTestId("stepper-warnings");
  expect(warningSection.textContent).toContain("Cảnh báo (1)");
  const warningRows = within(warningSection).getAllByRole("status");
  expect(warningRows).toHaveLength(1);
  expect(warningRows[0].textContent).toContain("fetch_failed");

  const noticeSection = screen.getByTestId("stepper-notices");
  expect(noticeSection.textContent).toContain("Lưu ý (1)");
  const noticeList = within(noticeSection).getByRole("list", {
    name: "Lưu ý trong quá trình chạy",
  });
  const noticeItems = within(noticeList).getAllByRole("listitem");
  expect(noticeItems).toHaveLength(1);
  const noticeNote = within(noticeItems[0]).getByRole("note");
  expect(noticeNote.textContent).toContain("Kiểm chứng Local");
});

it("implements roving tabIndex, focus movement, and wraparound across composer, mobile, and source tab lists (FE-10)", () => {
  render(
    <InputComposer
      engineLabel="Local"
      hasByok={false}
      isRunning={false}
      onOpenByok={noop}
      onSubmit={noop}
      onCancel={noop}
    />,
  );
  const composerList = screen.getByTestId("dev-input-type-tabs");
  const composerTabs = within(composerList).getAllByRole("tab");
  expect(composerTabs.map((el) => el.tabIndex)).toEqual([0, -1, -1]);

  composerTabs[0].focus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(composerTabs[1].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(composerTabs[1]);
  expect(composerTabs.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);

  // Second ArrowRight moves from Upload to Web (not Upload twice)
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(composerTabs[2].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(composerTabs[2]);

  // Wraparound right -> Paste, then left -> Web
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(composerTabs[0].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(composerTabs[0]);

  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(composerTabs[2].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(composerTabs[2]);

  cleanup();

  // Mobile tab list & Source tab list in SplitWorkbench
  const multiResult = makeManySourcesResult(3);
  render(<SplitWorkbench result={multiResult} />);

  const mobileList = screen.getByTestId("mobile-split-tabs");
  const mobileTabs = within(mobileList).getAllByRole("tab");
  expect(mobileTabs.map((el) => el.tabIndex)).toEqual([0, -1]);
  mobileTabs[0].focus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(mobileTabs[1].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(mobileTabs[1]);
  expect(mobileTabs.map((el) => el.tabIndex)).toEqual([-1, 0]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(mobileTabs[0].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(mobileTabs[0]);

  const sourceList = within(screen.getByTestId("source-pane")).getByRole("tablist");
  const sourceTabs = within(sourceList).getAllByRole("tab");
  expect(sourceTabs.map((el) => el.tabIndex)).toEqual([0, -1, -1]);
  sourceTabs[0].focus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(sourceTabs[1].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(sourceTabs[1]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(sourceTabs[2].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(sourceTabs[2]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  expect(sourceTabs[0].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(sourceTabs[0]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(sourceTabs[2].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(sourceTabs[2]);
});
