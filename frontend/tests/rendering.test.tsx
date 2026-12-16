import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DigestItemCard } from "../src/components/DigestItemCard.tsx";
import { ExportToolbar } from "../src/components/ExportToolbar.tsx";
import { SourcePane } from "../src/components/SourcePane.tsx";
import { makeResult } from "./fixtures.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const noop = () => {};

it("renders markup in titles, summaries and keywords as text and marks literal Unicode matches", () => {
  const script = "<script>alert(1)</script>";
  const image = "<img src=x onerror=alert(1)>";
  const title = `C++ | ${script} | (.*) | ${image}`;
  const summary = `GPT-4.1 | MÔ HÌNH NGÔN NGỮ | ${image} | ${script} | gpt-4X1`;
  const item = {
    ...makeResult().items[0],
    title, summary,
    matched_keywords: [script, image, "c++", "gpt-4.1", "(.*)", "mô hình ngôn ngữ"],
  };
  const { container } = render(
    <DigestItemCard item={item} originType="paste" verifiedRun activeCitation={null} onSelectCitation={noop} />,
  );
  expect(screen.getByRole("heading", { level: 3 }).textContent).toBe(title);
  expect(screen.getByText((_text, element) =>
    element?.tagName === "SPAN" && element.textContent === summary,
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

it("disables all four export buttons for unverified results", () => {
  render(<ExportToolbar result={{ ...makeResult(), verified: false, export_markdown: "" }} />);
  const buttons = screen.getAllByRole<HTMLButtonElement>("button");
  expect(buttons).toHaveLength(4);
  expect(buttons.every((button) => button.disabled)).toBe(true);
  expect(screen.getByText("verified: false")).toBeTruthy();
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
  await screen.findByText("Đã sao chép Markdown vào bộ nhớ tạm.");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(result.export_markdown);
});
