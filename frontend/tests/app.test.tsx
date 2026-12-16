import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { BriefRequest } from "../src/api/types.ts";
import { health, pasteText, successfulSse } from "./fixtures.ts";

function mockApi(devMode = false) {
  const runs = vi.fn<(init: RequestInit) => void>();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/health") return Response.json(health(devMode));
    if (url.startsWith("/api/dev/annotations?")) return Response.json([]);
    if (url === "/api/briefs/stream" && init) {
      runs(init);
      return new Response(successfulSse(), { headers: { "Content-Type": "text/event-stream" } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { runs, fetchMock };
}

function fillInterests() {
  fireEvent.change(screen.getByLabelText(/Chủ đề quan tâm/), { target: { value: "RAG" } });
}

async function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Tạo bản tin" }));
  await screen.findByTestId("claim-cl_supported");
}

function fillPaste() {
  fireEvent.change(screen.getByLabelText("Nội dung văn bản nguồn"), { target: { value: pasteText } });
  fillInterests();
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("sends the in-memory BYOK values only until Xóa khóa is used", async () => {
  const { runs } = mockApi();
  const key = "fixture-key-for-test-only";
  const baseUrl = "https://example.com/v1";
  const model = "fixture-model";
  render(<App />);
  fillPaste();
  fireEvent.click(screen.getByTestId("byok-open-btn"));
  fireEvent.change(screen.getByLabelText("API Key", { exact: true }), { target: { value: key } });
  fireEvent.change(screen.getByLabelText(/^Base URL/), { target: { value: baseUrl } });
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: model } });
  fireEvent.click(screen.getByTestId("byok-save-btn"));

  await submit();
  const [firstRequest] = runs.mock.calls[0];
  const headers = new Headers(firstRequest.headers);
  expect(headers.get("X-LLM-Api-Key")).toBe(key);
  expect(headers.get("X-LLM-Base-URL")).toBe(baseUrl);
  expect(headers.get("X-LLM-Model")).toBe(model);
  expect(firstRequest.body).not.toContain(key);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
  expect(document.cookie).toBe("");
  expect(location.href).not.toContain(key);

  fireEvent.click(screen.getByTestId("byok-open-btn"));
  fireEvent.click(screen.getByRole("button", { name: "Xóa khóa" }));
  for (const name of ["API Key", /^Base URL/, /^Model/]) {
    expect((screen.getByLabelText(name) as HTMLInputElement).value).toBe("");
  }
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(screen.queryByTestId("byok-modal")).toBeNull());
  await submit();
  expect(runs).toHaveBeenCalledTimes(2);
  expect([...new Headers(runs.mock.calls[1][0].headers).keys()].filter(
    (name) => name.startsWith("x-llm-"),
  )).toEqual([]);
});

describe("upload", () => {
  function selectFiles(files: File[]) {
    fireEvent.click(screen.getByTestId("tab-upload"));
    fireEvent.change(screen.getByTestId("upload-file-input"), { target: { files } });
    fillInterests();
  }

  it("uses the request's file_field names and supplies MIME for a typeless Markdown file", async () => {
    const { runs } = mockApi();
    render(<App />);
    const md = new File([pasteText], "brief.md");
    expect(md.type).toBe("");
    selectFiles([new File([pasteText], "brief.txt", { type: "text/plain" }), md]);
    await submit();

    const [request] = runs.mock.calls[0];
    expect(new Headers(request.headers).has("Content-Type")).toBe(false);
    expect(request.body).toBeInstanceOf(FormData);
    const form = request.body as FormData;
    const payload = JSON.parse(String(form.get("request"))) as BriefRequest;
    const fields = payload.inputs.map((input) => {
      if (input.origin_type !== "upload") throw new Error("Expected an upload input");
      return input.file_field;
    });
    expect([...form.keys()]).toEqual(["request", ...fields]);
    expect(new Set(fields).size).toBe(2);
    expect(fields.map((field) => {
      const file = form.get(field) as File;
      return [file.name, file.type, file.size];
    })).toEqual([
      ["brief.txt", "text/plain", pasteText.length],
      ["brief.md", "text/markdown", pasteText.length],
    ]);
  });

  it.each([
    { name: "wrong extension", files: [new File([pasteText], "brief.pdf")],
      message: /không đúng định dạng \(\.txt hoặc \.md\)/ },
    { name: "larger than 1 MB", files: [new File([new Uint8Array(1_048_577)], "large.md")],
      message: /vượt quá giới hạn 1 MB mỗi tệp/ },
  ])("rejects a file with $name before fetch", async ({ files, message }) => {
    const { runs } = mockApi();
    render(<App />);
    selectFiles(files);
    expect(screen.getByText(message)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tạo bản tin" }));
    expect(runs).not.toHaveBeenCalled();
    await screen.findByText(/Vui lòng chọn ít nhất/);
  });

  it("rejects the eleventh file and uploads only the ten accepted files", async () => {
    const { runs } = mockApi();
    render(<App />);
    selectFiles(Array.from({ length: 11 }, (_, index) => new File([pasteText], `brief-${index}.txt`)));
    expect(screen.getByText("Chỉ được tải tối đa 10 tệp trong một lần chạy.")).toBeTruthy();
    await submit();
    const form = runs.mock.calls[0][0].body as FormData;
    const files = [...form.values()].filter((entry): entry is File => entry instanceof File);
    expect(files).toHaveLength(10);
    expect(files.map(({ name }) => name)).not.toContain("brief-10.txt");
  });
});

it.each([false, true])("gates both dev panels when dev_mode is %s", async (devMode) => {
  const { fetchMock } = mockApi(devMode);
  render(<App />);
  fillPaste();
  await submit();
  if (devMode) {
    expect(screen.getByTestId("dev-options-panel")).toBeTruthy();
    expect(screen.getByTestId("dev-annotations-panel")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/dev\/annotations\?run_id=/), expect.anything(),
    ));
    return;
  }
  expect(screen.queryByTestId("dev-options-panel")).toBeNull();
  expect(screen.queryByTestId("dev-annotations-panel")).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => url.startsWith("/api/dev/"))).toBe(false);
});
