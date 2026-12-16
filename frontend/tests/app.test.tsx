import { File as NodeFile } from "node:buffer";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { BriefRequest } from "../src/api/types.ts";
import { encodeFrames, health, makeResult, pasteText, runningSse, successfulSse } from "./fixtures.ts";

function mockApi(devMode = false, stream = () => new Response(successfulSse())) {
  const runs = vi.fn<(init: RequestInit) => void>();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/health") return Response.json(health(devMode));
    if (url.startsWith("/api/dev/annotations?")) return Response.json([]);
    if (url === "/api/briefs/stream" && init) {
      runs(init);
      return stream();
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

it("keeps the BYOK key out of the HTML attribute throughout the drawer lifecycle", () => {
  mockApi();
  const marker = "fixture-key-for-test-only";
  render(<App />);
  const open = () => fireEvent.click(screen.getByTestId("byok-open-btn"));
  const input = () => screen.getByLabelText("API Key", { exact: true }) as HTMLInputElement;
  open();
  const originalInput = input();
  fireEvent.change(originalInput, { target: { value: marker } });
  expect(originalInput.hasAttribute("value")).toBe(false);
  fireEvent.click(screen.getByTestId("byok-save-btn"));
  expect(originalInput.value === "").toBe(true);
  open();
  expect(input().value === marker).toBe(true);
  expect(input().hasAttribute("value")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Hiện API Key" }));
  expect(input().value === marker).toBe(true);
  expect(input().hasAttribute("value")).toBe(false);
  fireEvent.click(screen.getByTestId("byok-clear-btn"));
  expect(input().value === "").toBe(true);
  expect(input().hasAttribute("value")).toBe(false);
});

it.each([false, true])("reports premature SSE EOF (result present: %s)", async (withResult) => {
  mockApi(false, () => new Response(runningSse() + (withResult ? encodeFrames([["result", makeResult()]]) : "")));
  render(<App />);
  fillPaste();
  fireEvent.click(screen.getByTestId("run-brief-btn"));
  expect((await screen.findByTestId("error-banner")).textContent).toContain("Luồng kiểm chứng kết thúc");
  expect(screen.queryByTestId("export-copy-md")).toBeNull();
  expect(screen.getByTestId("step-verifier").dataset.status).toBe("failed");
});

it.each(["failed", "cancelled"] as const)("preserves %s done despite trailing result and second done", async (status) => {
  mockApi(false, () => new Response(runningSse() + encodeFrames([
    ["done", { status, duration_ms: 30 }],
    ["result", makeResult()],
    ["done", { status: "completed", duration_ms: 40 }],
  ])));
  render(<App />);
  fillPaste();
  fireEvent.click(screen.getByTestId("run-brief-btn"));
  await screen.findByTestId(status === "failed" ? "error-banner" : "cancelled-banner");
  expect(screen.queryByTestId("export-copy-md")).toBeNull();
  expect(screen.getByTestId("step-verifier").dataset.status).not.toBe("running");
});

it("rejects completed done when the only result follows it", async () => {
  mockApi(false, () => new Response(encodeFrames([
    ["done", { status: "completed", duration_ms: 30 }],
    ["result", makeResult()],
  ])));
  render(<App />);
  fillPaste();
  fireEvent.click(screen.getByTestId("run-brief-btn"));
  expect((await screen.findByTestId("error-banner")).textContent).toContain("Luồng kiểm chứng kết thúc");
  expect(screen.queryByTestId("export-copy-md")).toBeNull();
});

it("keeps export and annotations unavailable until a successful done arrives", async () => {
  let complete!: () => void;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(runningSse() + encodeFrames([["result", makeResult()]])));
      complete = () => {
        controller.enqueue(encoder.encode(encodeFrames([["done", { status: "completed", duration_ms: 30 }]])));
        controller.close();
      };
    },
  });
  mockApi(true, () => new Response(body));
  render(<App />);
  fillPaste();
  fireEvent.click(screen.getByTestId("run-brief-btn"));
  await waitFor(() => expect(screen.getByTestId("step-verifier").dataset.status).toBe("running"));
  expect(screen.queryByTestId("export-copy-md")).toBeNull();
  expect(screen.queryByTestId("dev-annotations-panel")).toBeNull();
  complete();
  await screen.findByTestId("export-copy-md");
  await screen.findByTestId("dev-annotations-panel");
});

it("ends active steps when the stream transport fails", async () => {
  let disconnect!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(runningSse()));
      disconnect = () => controller.error(new TypeError("Connection lost"));
    },
  });
  mockApi(false, () => new Response(body));
  render(<App />);
  fillPaste();
  fireEvent.click(screen.getByTestId("run-brief-btn"));
  await waitFor(() => expect(screen.getByTestId("step-verifier").dataset.status).toBe("running"));
  disconnect();
  await screen.findByTestId("error-banner");
  expect(screen.getByTestId("step-verifier").dataset.status).toBe("failed");
});

describe("upload", () => {
  beforeEach(async () => {
    // Response uses Node's web APIs in jsdom. Use matching native multipart inputs.
    const form = await new Response("", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }).formData();
    vi.stubGlobal("FormData", form.constructor);
    vi.stubGlobal("File", NodeFile);
  });

  function selectFiles(files: File[]) {
    fireEvent.click(screen.getByTestId("tab-upload"));
    fireEvent.change(screen.getByTestId("upload-file-input"), { target: { files } });
    fillInterests();
  }

  async function readMultipart(request: RequestInit) {
    const bytes = await (request.body as Blob).arrayBuffer();
    return new Response(new Uint8Array(bytes), {
      headers: [...new Headers(request.headers)],
    }).formData();
  }

  it("uses the request's file_field names and supplies MIME for a typeless Markdown file", async () => {
    const { runs } = mockApi();
    render(<App />);
    const md = new File([pasteText], "brief.md");
    expect(md.type).toBe("");
    selectFiles([new File([pasteText], "brief.txt", { type: "text/plain" }), md]);
    await submit();

    const [request] = runs.mock.calls[0];
    const form = await readMultipart(request);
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
    { name: "larger than 1 MB", files: [new File([new Uint8Array(1_000_001)], "large.md")],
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

  it("accepts a file of exactly 1,000,000 bytes", async () => {
    const { runs } = mockApi();
    render(<App />);
    selectFiles([new File([new Uint8Array(1_000_000)], "large.md")]);
    await submit();
    expect(runs).toHaveBeenCalledTimes(1);
  });

  it("explains when multipart overhead brings the whole request over 4 MB", async () => {
    const { runs } = mockApi();
    render(<App />);
    selectFiles(Array.from({ length: 4 }, (_, i) => new File([new Uint8Array(1_000_000)], `tệp-${i}.txt`)));
    fireEvent.click(screen.getByTestId("run-brief-btn"));
    expect((await screen.findByTestId("error-banner")).textContent).toContain("4 MB toàn yêu cầu");
    expect(runs).not.toHaveBeenCalled();
  });

  it("rejects the eleventh file and uploads only the ten accepted files", async () => {
    const { runs } = mockApi();
    render(<App />);
    selectFiles(Array.from({ length: 11 }, (_, index) => new File([pasteText], `brief-${index}.txt`)));
    expect(screen.getByText("Chỉ được tải tối đa 10 tệp trong một lần chạy.")).toBeTruthy();
    await submit();
    const [request] = runs.mock.calls[0];
    const form = await readMultipart(request);
    const files = [...form.values()].filter((entry): entry is File => typeof entry !== "string");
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

it.each([
  { maxRounds: 1, candidateK: 1 },
  { maxRounds: 2, candidateK: 200 },
])("submits DTO endpoints max_rounds=$maxRounds and candidate_k=$candidateK", async ({ maxRounds, candidateK }) => {
  const { runs } = mockApi(true);
  render(<App />);
  fillPaste();
  fireEvent.click(await screen.findByRole("button", { name: /Tùy chọn nhà phát triển/ }));
  const rounds = screen.getByLabelText(/max_rounds/) as HTMLInputElement;
  const candidates = screen.getByLabelText(/candidate_k/) as HTMLInputElement;
  expect([rounds.min, rounds.max, candidates.min, candidates.max]).toEqual(["1", "2", "1", "200"]);
  fireEvent.change(rounds, { target: { value: maxRounds } });
  fireEvent.change(candidates, { target: { value: candidateK } });
  await submit();
  const request = JSON.parse(String(runs.mock.calls[0][0].body)) as BriefRequest;
  expect(request.options).toMatchObject({ max_rounds: maxRounds, candidate_k: candidateK });
});
