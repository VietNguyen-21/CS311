import { File as NodeFile } from "node:buffer";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { BriefRequest, HealthLlm } from "../src/api/types.ts";
import {
  configuredStudioLlm,
  encodeFrames,
  failedSse,
  health,
  makeDiscoverResponse,
  makeResult,
  makeRetrieveResponse,
  pasteText,
  runningSse,
  sampleCorpusStats,
  sseForResult,
  successfulSse,
} from "./fixtures.ts";

function mockApi(devMode = false, stream = () => new Response(successfulSse()), llm?: HealthLlm) {
  const runs = vi.fn<(init: RequestInit) => void>();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/health") return Response.json(health(devMode, llm));
    if (url === "/api/corpus/stats") {
      return Response.json(sampleCorpusStats);
    }
    if (url.startsWith("/api/discover")) {
      const parsed = new URL(url, "http://localhost");
      const topic = (parsed.searchParams.get("topic") ?? "for_you") as Parameters<typeof makeDiscoverResponse>[0];
      return Response.json(makeDiscoverResponse(topic));
    }
    if (url === "/api/retrieve") {
      const body = init?.body ? JSON.parse(String(init.body)) as { query?: string } : {};
      return Response.json(makeRetrieveResponse(body.query ?? "rag"));
    }
    if (url === "/api/dev/storage/status") {
      return Response.json({
        coverage: sampleCorpusStats,
        tables: { articles: 0, sources: 0, runs: 0, crawl_cache: 0, feedback: 0, profiles: 0 },
        deployment: {
          storage_backend: "memory",
          db_configured: false,
          supabase_host: null,
          pooler_port: null,
          transaction_pooler: false,
          auth_enabled: false,
          public_supabase_url: null,
          server_keys_status: {
            gemini: "missing",
            groq: "missing",
            openai: "missing",
            cron_secret: "missing",
            service_role: "missing",
          },
        },
      });
    }
    if (url.startsWith("/api/dev/annotations?")) return Response.json([]);
    if (url.startsWith("/api/dev/metrics/adlc?")) return Response.json({ series: [] });
    if (url === "/api/briefs/stream" && init) {
      runs(init);
      return stream();
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { runs, fetchMock };
}

function click(id: string) {
  fireEvent.click(screen.getByTestId(id));
}

async function verifyFirstDiscoverCard() {
  const btn = await screen.findByTestId("discover-verify-a_disc_1");
  fireEvent.click(btn);
}

async function submit(id?: string) {
  if (id) {
    click(id);
  } else if (screen.queryByTestId("detail-retry-btn")) {
    click("detail-retry-btn");
  } else {
    await verifyFirstDiscoverCard();
  }
  await screen.findByTestId("claim-cl_supported");
}

async function openDev() {
  fireEvent.click(await screen.findByTestId("dev-studio-btn"));
}

function openByok() {
  click("dev-byok-btn");
  click("engine-option-byok");
}

function expectNoExports() {
  for (const action of ["copy-md", "download-md", "download-json"]) {
    expect(screen.queryByTestId(`export-${action}`)).toBeNull();
  }
  expect(screen.queryByTestId("split-workbench")).toBeNull();
}

it("renders bilingual cluster labels as text and supports results without clusters", async () => {
  const result = makeResult();
  const [bilingual, legacy] = result.items;
  bilingual.matched_clusters = ["ml", "<b>học máy</b>"];
  bilingual.matched_keywords = ["ml", "học máy", "machine learning"];
  mockApi(false, () => new Response(sseForResult(result)));
  render(<App />);

  await submit();
  const clusters = screen.getByTestId(`matched-clusters-${bilingual.id}`);
  expect(clusters.textContent).toContain("<b>học máy</b>");
  expect(clusters.querySelector("b")).toBeNull();
  expect(clusters.querySelector("mark")?.textContent).toBe("ml");
  expect(screen.queryByTestId(`matched-clusters-${legacy.id}`)).toBeNull();
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("sends the in-memory BYOK values only until Xóa khóa is used", async () => {
  const { runs } = mockApi(true, undefined, configuredStudioLlm);
  const key = "fixture-key-for-test-only";
  const baseUrl = "https://example.com/v1";
  const model = "fixture-model";
  render(<App />);
  await openDev();
  openByok();
  fireEvent.change(screen.getByTestId("byok-api-key-input"), { target: { value: key } });
  fireEvent.change(screen.getByTestId("byok-base-url-input"), { target: { value: baseUrl } });
  fireEvent.change(screen.getByTestId("byok-model-input"), { target: { value: model } });
  fireEvent.click(screen.getByTestId("byok-save-btn"));

  await submit("dev-quick-run-btn");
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

  openByok();
  click("byok-clear-btn");
  expect(screen.queryByTestId("byok-api-key-input")).toBeNull();
  click("engine-option-byok");
  for (const id of ["api-key", "base-url", "model"]) {
    expect(screen.getByTestId<HTMLInputElement>(`byok-${id}-input`).value).toBe("");
  }
  fireEvent.keyDown(screen.getByTestId("byok-modal"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByTestId("byok-modal")).toBeNull());
  await submit("dev-quick-run-btn");
  expect(runs).toHaveBeenCalledTimes(2);
  expect([...new Headers(runs.mock.calls[1][0].headers).keys()].filter(
    (name) => name.startsWith("x-llm-"),
  )).toEqual([]);
});

it("keeps the BYOK key out of the HTML attribute throughout the dialog lifecycle (FE-01)", async () => {
  mockApi(true);
  const marker = "fixture-key-for-test-only";
  render(<App />);
  await openDev();
  const input = () => screen.getByTestId("byok-api-key-input") as HTMLInputElement;
  openByok();
  const originalInput = input();
  fireEvent.change(originalInput, { target: { value: marker } });
  expect(originalInput.hasAttribute("value")).toBe(false);
  fireEvent.click(screen.getByTestId("byok-save-btn"));
  expect(originalInput.value).toBe("");
  openByok();
  expect(input().value === marker).toBe(true);
  expect(input().hasAttribute("value")).toBe(false);
  fireEvent.click(screen.getByTestId("byok-toggle-visibility"));
  expect(input().value === marker).toBe(true);
  expect(input().hasAttribute("value")).toBe(false);
  const populated = input();
  click("byok-clear-btn");
  expect(populated.value).toBe("");
  click("engine-option-byok");
  expect(input().value).toBe("");
  expect(input().hasAttribute("value")).toBe(false);
});

it("omits Studio overrides and BYOK headers when returning to the User UI", async () => {
  const { runs } = mockApi(true, undefined, configuredStudioLlm);
  render(<App />);
  await openDev();
  fireEvent.change(screen.getByTestId("dev-provider-select"), { target: { value: "openai" } });
  click("dev-model-preset-gpt-4.1");
  openByok();
  fireEvent.change(screen.getByTestId("byok-api-key-input"), { target: { value: "fixture-key-for-test-only" } });
  click("byok-save-btn");
  click("dev-exit-btn");

  for (const id of ["dev-byok-btn", "dev-provider-select", "dev-model-input"]) {
    expect(screen.queryByTestId(id)).toBeNull();
  }
  await submit();
  const [request] = runs.mock.calls[0];
  const { options } = JSON.parse(String(request.body)) as BriefRequest;
  expect(options).not.toHaveProperty("provider");
  expect(options).not.toHaveProperty("model");
  expect([...new Headers(request.headers).keys()].filter((name) => name.startsWith("x-llm-"))).toEqual([]);
});

it("explains an unavailable server AI and disables verification", async () => {
  const { runs } = mockApi(false, undefined, { server_ai: false });
  render(<App />);
  expect((await screen.findByTestId("server-ai-unavailable-notice")).textContent)
    .toContain("AI máy chủ chưa được cấu hình");
  const verifyBtn = await screen.findByTestId<HTMLButtonElement>("discover-verify-a_disc_1");
  expect(verifyBtn.disabled).toBe(true);
  expect(verifyBtn.getAttribute("aria-describedby")?.split(" ")).toContain("server-ai-unavailable-notice");
  fireEvent.click(verifyBtn);
  expect(runs).not.toHaveBeenCalled();
});

it.each([false, true])("reports premature SSE EOF (result present: %s)", async (withResult) => {
  mockApi(false, () => new Response(runningSse() + (withResult ? encodeFrames([["result", makeResult()]]) : "")));
  render(<App />);
  await verifyFirstDiscoverCard();
  expect((await screen.findByTestId("error-banner")).textContent).toContain("Luồng kiểm chứng kết thúc");
  expect(screen.queryByTestId("export-copy-md")).toBeNull();
  if (!screen.queryByTestId("step-verifier")) click("stepper-toggle-btn");
  expect(screen.getByTestId("step-verifier").dataset.status).toBe("failed");
});

it.each(["failed", "cancelled"] as const)("preserves %s done despite trailing result and second done", async (status) => {
  mockApi(false, () => new Response(runningSse() + encodeFrames([
    ["done", { status, duration_ms: 30 }],
    ["result", makeResult()],
    ["done", { status: "completed", duration_ms: 40 }],
  ])));
  render(<App />);
  await verifyFirstDiscoverCard();
  await screen.findByTestId(status === "failed" ? "error-banner" : "cancelled-banner");
  expect(screen.queryByTestId("export-copy-md")).toBeNull();
  if (!screen.queryByTestId("step-verifier")) click("stepper-toggle-btn");
  expect(screen.getByTestId("step-verifier").dataset.status).not.toBe("running");
});

it("rejects completed done when the only result follows it", async () => {
  mockApi(false, () => new Response(encodeFrames([
    ["done", { status: "completed", duration_ms: 30 }],
    ["result", makeResult()],
  ])));
  render(<App />);
  await verifyFirstDiscoverCard();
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
  const { fetchMock } = mockApi(true, () => new Response(body));
  render(<App />);
  await openDev();
  click("dev-quick-run-btn");
  await waitFor(() => expect(screen.getByTestId("step-verifier").dataset.status).toBe("running"));
  expect(screen.queryByTestId("export-copy-md")).toBeNull();
  click("dev-tab-annotations");
  expect(screen.queryByTestId("dev-ann-claim-select")).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => url.startsWith("/api/dev/"))).toBe(false);
  complete();
  await screen.findByTestId("export-copy-md");
  await screen.findByTestId("dev-ann-claim-select");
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
  await verifyFirstDiscoverCard();
  await waitFor(() => expect(screen.getByTestId("step-verifier").dataset.status).toBe("running"));
  disconnect();
  await screen.findByTestId("error-banner");
  if (!screen.queryByTestId("step-verifier")) click("stepper-toggle-btn");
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

  async function selectFiles(files: File[]) {
    await openDev();
    click("dev-tab-inputs");
    click("dev-tab-upload");
    fireEvent.change(screen.getByTestId("upload-file-input"), { target: { files } });
  }

  async function readMultipart(request: RequestInit) {
    const bytes = await (request.body as Blob).arrayBuffer();
    return new Response(new Uint8Array(bytes), {
      headers: [...new Headers(request.headers)],
    }).formData();
  }

  it("uses the request's file_field names and supplies MIME for a typeless Markdown file", async () => {
    const { runs } = mockApi(true);
    render(<App />);
    const md = new File([pasteText], "brief.md");
    expect(md.type).toBe("");
    await selectFiles([new File([pasteText], "brief.txt", { type: "text/plain" }), md]);
    await submit("dev-submit-inputs-btn");

    const [request] = runs.mock.calls[0];
    const form = await readMultipart(request);
    const payload = JSON.parse(String(form.get("request"))) as BriefRequest;
    const fields = (payload.inputs ?? []).map((input) => {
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
    const { runs } = mockApi(true);
    render(<App />);
    await selectFiles(files);
    expect(screen.getByText(message)).toBeTruthy();
    click("dev-submit-inputs-btn");
    expect(runs).not.toHaveBeenCalled();
    await screen.findByText(/Vui lòng chọn ít nhất/);
  });

  it("accepts a file of exactly 1,000,000 bytes", async () => {
    const { runs } = mockApi(true);
    render(<App />);
    await selectFiles([new File([new Uint8Array(1_000_000)], "large.md")]);
    await submit("dev-submit-inputs-btn");
    expect(runs).toHaveBeenCalledTimes(1);
  });

  it("explains when multipart overhead brings the whole request over 4 MB", async () => {
    const { runs } = mockApi(true);
    render(<App />);
    await selectFiles(Array.from({ length: 4 }, (_, i) => new File([new Uint8Array(1_000_000)], `tệp-${i}.txt`)));
    click("dev-submit-inputs-btn");
    expect((await screen.findByTestId("dev-error-banner")).textContent).toContain("4 MB toàn yêu cầu");
    expect(runs).not.toHaveBeenCalled();
  });

  it("rejects the eleventh file and uploads only the ten accepted files", async () => {
    const { runs } = mockApi(true);
    render(<App />);
    await selectFiles(Array.from({ length: 11 }, (_, index) => new File([pasteText], `brief-${index}.txt`)));
    expect(screen.getByText("Chỉ được tải tối đa 10 tệp trong một lần chạy.")).toBeTruthy();
    await submit("dev-submit-inputs-btn");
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
  await submit();
  if (devMode) {
    await openDev();
    expect(screen.getByTestId("dev-overrides-panel")).toBeTruthy();
    await submit("dev-quick-run-btn");
    click("dev-tab-annotations");
    expect(screen.getByTestId("dev-annotations-panel")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/dev\/annotations\?run_id=/), expect.anything(),
    ));
    return;
  }
  expect(screen.queryByTestId("dev-studio-btn")).toBeNull();
  expect(screen.queryByTestId("dev-overrides-panel")).toBeNull();
  expect(screen.queryByTestId("dev-annotations-panel")).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => url.startsWith("/api/dev/"))).toBe(false);
});

it.each([
  { maxRounds: 1, candidateK: 1 },
  { maxRounds: 2, candidateK: 200 },
])("submits DTO endpoints max_rounds=$maxRounds and candidate_k=$candidateK", async ({ maxRounds, candidateK }) => {
  const { runs } = mockApi(true);
  render(<App />);
  await openDev();
  const rounds = screen.getByTestId("dev-max-rounds-input") as HTMLInputElement;
  const candidates = screen.getByTestId("dev-candidate-k-input") as HTMLInputElement;
  expect([rounds.min, rounds.max, candidates.min, candidates.max]).toEqual(["1", "2", "1", "200"]);
  fireEvent.change(rounds, { target: { value: maxRounds } });
  fireEvent.change(candidates, { target: { value: candidateK } });
  await submit("dev-quick-run-btn");
  const request = JSON.parse(String(runs.mock.calls[0][0].body)) as BriefRequest;
  expect(request.options).toMatchObject({ max_rounds: maxRounds, candidate_k: candidateK });
});

it.each([
  ["all IDs absent", (body: string) => body.replaceAll(/"run_id":"[^"]+",/g, "")],
  ["null result ID", (body: string) => body.replace(/(event: result\ndata: \{"run_id":)"[^"]+"/, "$1null")],
  ["null result payload", (body: string) => body.replace(/(event: result\ndata: )[^\n]+/, "$1null")],
  ["conflicting result status", (body: string) => body.replace(/(event: result\ndata: .*?"status":)"completed"/, '$1"failed"')],
] as const)("rejects an SSE replay with %s (FE-21)", async (_name, corrupt) => {
  const bad = corrupt(successfulSse());
  expect(bad).not.toBe(successfulSse());
  mockApi(false, () => new Response(bad));
  render(<App />);
  await verifyFirstDiscoverCard();
  expect((await screen.findByTestId("error-banner")).textContent).toContain("Luồng kiểm chứng kết thúc");
  expectNoExports();
});

function pendingRun(prefix: string) {
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
      stream.enqueue(encoder.encode(prefix));
    },
  });
  return {
    response: () => new Response(body),
    finish(tail: string) {
      stream.enqueue(encoder.encode(tail));
      stream.close();
    },
  };
}

function openDevInputs() {
  click("dev-tab-inputs");
  fireEvent.change(screen.getByLabelText("Nội dung văn bản nguồn"), { target: { value: pasteText } });
  click("dev-submit-inputs-btn");
}

it("keeps server provider and model overrides scoped to Studio quick runs", async () => {
  const { runs } = mockApi(true, undefined, configuredStudioLlm);
  render(<App />);
  await openDev();
  fireEvent.change(screen.getByTestId("dev-provider-select"), { target: { value: "openai" } });
  click("dev-model-preset-gpt-4.1");
  fireEvent.change(screen.getByTestId("dev-max-rounds-input"), { target: { value: "1" } });
  openDevInputs();
  await screen.findByTestId("claim-cl_supported");

  const { options } = JSON.parse(String(runs.mock.calls[0][0].body)) as BriefRequest;
  expect(options).not.toHaveProperty("provider");
  expect(options).not.toHaveProperty("model");
  expect(options?.max_rounds).toBe(1);
  expect(screen.getByTestId("stepper-status-text").textContent).toContain("Gemini · gemini-3.5-flash-lite");
});

it.each(["error", "abort", "invalid stream"] as const)(
  "clears the successful selection during a new run and after %s (FE-22)",
  async (terminal) => {
    const runId = "run_replacement";
    const replacement = pendingRun(runningSse().replaceAll(makeResult().run_id, runId));
    const first = vi.fn()
      .mockImplementationOnce(() => new Response(successfulSse()))
      .mockImplementationOnce(replacement.response);
    mockApi(false, first);
    render(<App />);
    await submit();
    click("detail-back-btn");
    await verifyFirstDiscoverCard();
    await waitFor(() => expect(screen.getByTestId("step-verifier").dataset.status).toBe("running"));
    expectNoExports();
    if (terminal === "abort") {
      click("cancel-run-btn");
      await screen.findByTestId("cancelled-banner");
    } else {
      const tail = terminal === "error"
        ? failedSse().replaceAll(makeResult().run_id, runId)
        : encodeFrames([["result", makeResult()]], runId);
      replacement.finish(tail);
      await screen.findByTestId("error-banner");
    }
    expectNoExports();
    click("rail-nav-profile");
    click("profile-tab-history");
    click(`history-restore-${makeResult().run_id}`);
    expect(screen.getByTestId("export-download-json")).toBeTruthy();
  },
);

it.each(["verified", "verify-off", "in flight"] as const)(
  "restores the user's independent run after a raw Dev run that is %s (FE-23)",
  async (mode) => {
    const user = makeResult();
    const dev = makeResult();
    dev.run_id = "run_dev_experiment";
    dev.verified = mode !== "verify-off";
    dev.items[0].claims[0].id = "cl_raw_dev";
    dev.items[0].claims[0].published = dev.verified;
    const body = sseForResult(dev);
    const split = body.indexOf("id: 1");
    const pending = pendingRun(body.slice(0, split));
    const { runs } = mockApi(true, vi.fn()
      .mockImplementationOnce(() => new Response(successfulSse()))
      .mockImplementationOnce(mode === "in flight" ? pending.response : () => new Response(body)));
    render(<App />);
    await submit();
    const userStatus = screen.getByTestId("stepper-status-text").textContent;
    await openDev();
    expectNoExports();
    if (mode === "verify-off") click("dev-toggle-verify");
    openDevInputs();
    if (mode === "verify-off") {
      expect(JSON.parse(String(runs.mock.calls[1][0].body)).options.verify).toBe(false);
    }
    if (mode === "in flight") {
      await waitFor(() => expect(screen.getByTestId("stepper-status-text").textContent).toContain("Đang"));
    } else {
      await screen.findByTestId("claim-cl_raw_dev");
    }
    click("dev-exit-btn");
    expect(screen.getByTestId("claim-cl_supported")).toBeTruthy();
    expect(screen.getByTestId("stepper-status-text").textContent).toBe(userStatus);
    expect(screen.getByTestId("export-download-json")).toBeTruthy();
    if (mode === "in flight") {
      await act(async () => pending.finish(body.slice(split)));
    }
    expect(screen.queryByTestId("claim-cl_raw_dev")).toBeNull();
    click("rail-nav-profile");
    click("profile-tab-history");
    expect(screen.getByTestId(`history-restore-${user.run_id}`)).toBeTruthy();
    expect(screen.queryByTestId(`history-restore-${dev.run_id}`)).toBeNull();
    await openDev();
    await screen.findByTestId("claim-cl_raw_dev");
  },
);

it("gates a previous Dev trace and annotations when starting another run (FE-22)", async () => {
  const next = pendingRun(runningSse());
  const { fetchMock } = mockApi(true, vi.fn()
    .mockImplementationOnce(() => new Response(successfulSse()))
    .mockImplementationOnce(next.response));
  render(<App />);
  await openDev();
  await submit("dev-quick-run-btn");
  click("dev-tab-annotations");
  await screen.findByTestId("dev-ann-claim-select");
  click("dev-tab-trace");
  expect(screen.getByTestId("dev-trace-pre").textContent).toContain(makeResult().run_id);
  click("dev-quick-run-btn");
  expect(screen.queryByTestId("dev-trace-pre")).toBeNull();
  click("dev-tab-annotations");
  expect(screen.queryByTestId("dev-ann-claim-select")).toBeNull();
  expect(fetchMock.mock.calls.filter(([url]) => url.startsWith("/api/dev/annotations?"))).toHaveLength(1);
});

it("clears the selected Studio result on invalid submission but retains its history (FE-39)", async () => {
  const { runs } = mockApi(true);
  render(<App />);
  await openDev();
  await submit("dev-quick-run-btn");

  click("dev-exit-btn");
  click("rail-nav-profile");
  for (const chip of screen.getAllByRole("button", { name: /^Gỡ chủ đề / })) {
    fireEvent.click(chip);
  }
  await openDev();
  click("dev-tab-trace");
  expect(screen.getByTestId("dev-trace-pre").textContent).toContain(makeResult().run_id);
  click("dev-quick-run-btn");
  expect(screen.getByTestId("dev-error-banner").textContent).toContain("invalid_request");
  expect(screen.getByTestId("stepper-status-text").textContent).toContain("0/11 bước hoàn tất");
  expectNoExports();
  expect(runs).toHaveBeenCalledTimes(1);

  expect(screen.queryByTestId("dev-trace-pre")).toBeNull();
  click("dev-tab-annotations");
  expect(screen.queryByTestId("dev-ann-claim-select")).toBeNull();
  click("dev-tab-adlc");
  expect(screen.getByTestId(`adlc-run-${makeResult().run_id}`)).toBeTruthy();
});

it("uses the fixed Studio message for a server invalid_request and stale-selection recovery for User verify (FE-51)", async () => {
  const serverMessage = "Server validation details";
  mockApi(true, () => Response.json({ error: { code: "invalid_request", message: serverMessage } }, { status: 422 }));
  render(<App />);
  await verifyFirstDiscoverCard();
  const userBanner = await screen.findByTestId("error-banner");
  expect(userBanner.textContent).toContain("không còn hợp lệ hoặc đã hết hạn lưu trữ");
  expect(userBanner.textContent).not.toContain(serverMessage);
  expect(screen.getByTestId("detail-refresh-discover-btn")).toBeTruthy();

  await openDev();
  click("dev-quick-run-btn");
  const devBanner = await screen.findByTestId("dev-error-banner");
  expect(devBanner.textContent).toContain("Dữ liệu yêu cầu chưa hợp lệ.");
  expect(devBanner.textContent).not.toContain(serverMessage);
});

it.each(["draft", "post", "refresh"] as const)(
  "keeps an obsolete annotation %s out of the next Studio run (FE-40)",
  async (ordering) => {
    const next = makeResult();
    next.run_id = "run_annotations_b";
    next.items[0].claims[0].id = "cl_b";
    const { fetchMock } = mockApi(true, vi.fn()
      .mockImplementationOnce(() => new Response(successfulSse()))
      .mockImplementationOnce(() => new Response(sseForResult(next))));
    const baseFetch = fetchMock.getMockImplementation()!;
    const create = vi.fn();
    let release!: (response: Response) => void;
    const late = new Promise<Response>((resolve) => { release = resolve; });
    const oldRow = {
      id: "feedback_a", run_id: makeResult().run_id, claim_id: "cl_supported",
      label: "incorrect", note: "only_for_A", created_at: next.created_at,
    };
    let oldLists = 0;
    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/dev/annotations") {
        create(JSON.parse(String(init?.body)), init?.signal);
        return ordering === "post" ? late : Response.json(oldRow);
      }
      if (url === `/api/dev/annotations?run_id=${makeResult().run_id}` && ++oldLists > 1) {
        return ordering === "refresh" ? late : Response.json([oldRow]);
      }
      return baseFetch(url, init);
    });

    render(<App />);
    await openDev();
    await submit("dev-quick-run-btn");
    click("dev-tab-annotations");
    await waitFor(() => expect(screen.queryByText("Đang tải…")).toBeNull());
    click("dev-ann-quick-incorrect");
    fireEvent.change(screen.getByTestId("dev-ann-note-input"), { target: { value: oldRow.note } });
    if (ordering !== "draft") click("dev-ann-save-btn");
    if (ordering === "refresh") await waitFor(() => expect(oldLists).toBe(2));
    click("dev-quick-run-btn");
    await screen.findByTestId("claim-cl_b");
    expect(screen.getByTestId<HTMLInputElement>("dev-ann-note-input").value).toBe("");
    expect(screen.getByTestId<HTMLSelectElement>("dev-ann-label-select").value).toBe("correct");
    expect(screen.getByTestId<HTMLSelectElement>("dev-ann-claim-select").value).toBe("cl_b");
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("dev-ann-save-btn").disabled).toBe(false));

    if (ordering !== "draft") {
      expect(create.mock.calls[0][0]).toMatchObject({
        run_id: oldRow.run_id, claim_id: oldRow.claim_id, label: oldRow.label, note: oldRow.note,
      });
      await act(async () => release(Response.json(ordering === "post" ? oldRow : [oldRow])));
      expect(create.mock.calls[0][1]?.aborted).toBe(true);
    }
    expect(oldLists).toBe(ordering === "refresh" ? 2 : 1);
    expect(screen.getByTestId("dev-annotations-panel").textContent).toContain("Nhãn đã lưu (0)");
    expect(screen.queryByText(/Đã lưu nhãn đánh giá/)).toBeNull();
    expect(screen.queryByText("only_for_A")).toBeNull();
    if (ordering === "draft") {
      click("dev-ann-save-btn");
      expect(create.mock.calls[0][0]).toEqual({ run_id: next.run_id, claim_id: "cl_b", label: "correct" });
      await screen.findByText("Đã lưu nhãn đánh giá vào máy chủ.");
    }
  },
);

it("finishes loading the current annotations before allowing a save (FE-40)", async () => {
  const { fetchMock } = mockApi(true);
  const baseFetch = fetchMock.getMockImplementation()!;
  let release!: (response: Response) => void;
  const initialList = new Promise<Response>((resolve) => { release = resolve; });
  fetchMock.mockImplementation((url, init) =>
    url.startsWith("/api/dev/annotations?") ? initialList : baseFetch(url, init),
  );
  render(<App />);
  await openDev();
  await submit("dev-quick-run-btn");
  click("dev-tab-annotations");
  const save = screen.getByTestId<HTMLButtonElement>("dev-ann-save-btn");
  expect(save.disabled).toBe(true);
  await act(async () => release(Response.json([])));
  expect(save.disabled).toBe(false);
});

it("directs the empty annotations panel to Studio runs (FE-48)", async () => {
  mockApi(true);
  render(<App />);
  await openDev();
  click("dev-tab-annotations");
  const guidance = screen.getByTestId("dev-annotations-panel").textContent;
  expect(guidance).toContain("Chạy thử nghiệm Pipeline");
  expect(guidance).toContain("Đầu vào thử nghiệm");
  expect(guidance).not.toContain("Bản tin hôm nay");
});

it.each(["queued", "late"] as const)(
  "keeps a %s Studio completion out of the user's live region (FE-41)",
  async (ordering) => {
    const studio = makeResult();
    studio.run_id = "run_studio_toast";
    studio.items = [];
    const studioStream = pendingRun("");
    mockApi(true, vi.fn()
      .mockImplementationOnce(() => new Response(successfulSse()))
      .mockImplementationOnce(studioStream.response));
    render(<App />);
    await submit();
    await openDev();
    const live = screen.getByTestId("toast-host");
    expect(live.textContent).not.toContain("Hoàn tất tổng hợp");
    click("dev-quick-run-btn");
    const completion = "Hoàn tất tổng hợp (0 bài · 0 nhận định xác minh).";
    if (ordering === "queued") {
      await act(async () => studioStream.finish(sseForResult(studio)));
      expect(live.textContent).toContain(completion);
    }
    click("dev-exit-btn");
    if (ordering === "late") {
      await act(async () => studioStream.finish(sseForResult(studio)));
    }
    expect(live.textContent).not.toContain(completion);
    expect(screen.getByTestId("claim-cl_supported")).toBeTruthy();
    await openDev();
    expect(live.textContent).not.toContain(completion);
    expect(screen.getByTestId("stepper-status-text").textContent).toContain("Đã hoàn tất");
  },
);

it("captures the BYOK model at submission and keeps it with the Studio run (FE-42)", async () => {
  const run = { ...makeResult(), run_mode: "byok" as const };
  const pending = pendingRun("");
  const { runs } = mockApi(true, pending.response);
  render(<App />);
  await openDev();
  openByok();
  fireEvent.change(screen.getByTestId("byok-api-key-input"), {
    target: { value: "fixture-key-for-model-test" },
  });
  fireEvent.change(screen.getByTestId("byok-model-input"), { target: { value: "sample-A" } });
  click("byok-save-btn");
  expect(screen.getByTestId("stepper-status-text").textContent).toContain("BYOK · sample-A");
  click("dev-quick-run-btn");
  expect(new Headers(runs.mock.calls[0][0].headers).get("X-LLM-Model")).toBe("sample-A");

  openByok();
  fireEvent.change(screen.getByTestId("byok-model-input"), { target: { value: "sample-B" } });
  click("byok-save-btn");
  await act(async () => pending.finish(sseForResult(run)));
  expect(screen.getByTestId("stepper-status-text").textContent).toContain("BYOK · sample-A");

  click("dev-exit-btn");
  await openDev();
  expect(screen.getByTestId("stepper-status-text").textContent).toContain("BYOK · sample-A");
  click("dev-tab-adlc");
  expect(screen.getByTestId("dev-adlc-panel").textContent).toContain("sample-A");
  expect(screen.getByTestId("dev-adlc-panel").textContent).not.toContain("sample-B");
});

it("drops clipboard feedback when the selected run changes during the copy", async () => {
  const next = { ...makeResult(), run_id: "run_new_selection" };
  mockApi(false, vi.fn()
    .mockImplementationOnce(() => new Response(successfulSse()))
    .mockImplementationOnce(() => new Response(sseForResult(next))));
  let copied!: () => void;
  const writeText = vi.fn(() => new Promise<void>((resolve) => { copied = resolve; }));
  vi.stubGlobal("navigator", Object.defineProperty(Object.create(navigator), "clipboard", {
    value: { writeText },
  }));
  render(<App />);
  await submit();
  click("export-copy-md");
  click("detail-back-btn");
  await submit();
  expect(writeText).toHaveBeenCalledOnce();
  await act(async () => copied());
  expect(screen.getByTestId("toast-host").textContent).not.toContain("Đã sao chép");
});

it("clears the Studio selection and keeps its record when raw input is invalid (FE-39)", async () => {
  const { runs } = mockApi(true);
  render(<App />);
  await openDev();
  await submit("dev-quick-run-btn");
  click("dev-tab-inputs");
  click("dev-submit-inputs-btn");
  expect(runs).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("dev-error-banner").textContent).toContain("invalid_request");
  expect(screen.getByTestId("stepper-status-text").textContent).toContain("0/11 bước hoàn tất");
  expectNoExports();
  click("dev-tab-adlc");
  expect(screen.getByTestId(`adlc-run-${makeResult().run_id}`)).toBeTruthy();
});

it.each([false, true])("restores the terminal steps and warnings (editor ran: %s) (FE-25)", async (editorRan) => {
  const body = editorRan ? successfulSse() : successfulSse().split("\n\n")
    .filter((frame) => !frame.includes('"node":"editor"') && !frame.includes('"node":"verifier","round":1'))
    .join("\n\n");
  mockApi(false, () => new Response(body));
  render(<App />);
  await submit();
  if (!screen.queryByTestId("step-editor")) click("stepper-toggle-btn");
  const editor = screen.getByTestId("step-editor");
  expect(editor.dataset.status).toBe(editorRan ? "ok" : "skipped");
  if (editorRan) expect(editor.textContent).toContain("vòng 1 · 33 ms");
  expect(screen.getByTestId("step-verifier").textContent).toContain(editorRan ? "vòng 2 · 41 ms" : "vòng 1 · 33 ms");
  const status = screen.getByTestId("stepper-status-text").textContent;
  const warnings = screen.getByTestId("stepper-warnings").textContent;
  click("rail-nav-profile");
  click("profile-tab-history");
  click(`history-restore-${makeResult().run_id}`);
  click("stepper-toggle-btn");
  expect(screen.getByTestId("stepper-status-text").textContent).toBe(status);
  expect(screen.getByTestId("stepper-warnings").textContent).toBe(warnings);
  expect(screen.getByTestId("step-editor").textContent).toBe(editor.textContent);
  expect(screen.getByTestId("step-editor").dataset.status).toBe(editor.dataset.status);
});

it("keeps ADLC aggregates and individual durations, with version buttons as the only selectors (FE-30)", async () => {
  const versions = [120, 350, 80];
  const streams = versions.map((duration, index) => sseForResult({
    ...makeResult(), run_id: `run_adlc_${index}`,
  }).replace('"duration_ms":250', `"duration_ms":${duration}`));
  mockApi(true, () => new Response(streams.shift()));
  render(<App />);
  await openDev();
  await submit("dev-quick-run-btn");
  await submit("dev-quick-run-btn");
  click("dev-toggle-verify");
  await submit("dev-quick-run-btn");
  click("dev-tab-adlc");
  expect(screen.getByText("Độ trễ trung bình: 235 ms")).toBeTruthy();
  expect(screen.getByTestId("adlc-run-run_adlc_0").textContent).toContain("120 ms");
  expect(screen.getByTestId("adlc-run-run_adlc_1").textContent).toContain("350 ms");
  expect(screen.queryByTestId("adlc-run-run_adlc_2")).toBeNull();
  const alternate = screen.getByRole("button", { name: /-noverify$/ });
  for (const group of screen.getAllByRole("img").flatMap((chart) => [...chart.querySelectorAll("g")])) {
    fireEvent.click(group);
  }
  expect(alternate.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(alternate);
  expect(alternate.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("Độ trễ trung bình: 80 ms")).toBeTruthy();
  expect(screen.getByTestId("adlc-run-run_adlc_2").textContent).toContain("80 ms");
});

it("keeps the Studio draft across tabs and clears it on reset and exit (FE-32)", async () => {
  mockApi(true);
  render(<App />);
  await openDev();
  click("dev-tab-inputs");
  const input = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
  const fill = (label: string | RegExp, value: string) => fireEvent.change(input(label), { target: { value } });
  const switchAway = () => {
    click("dev-tab-overrides");
    expect(screen.queryByRole("form", { name: "Đầu vào thử nghiệm nhà phát triển" })).toBeNull();
    click("dev-tab-inputs");
  };

  fill("Nội dung văn bản nguồn", pasteText);
  fill(/Chủ đề quan tâm/, "vector search");
  click("paste-mode-articles");
  fill(/Tiêu đề/, "Saved article");
  fill("Nội dung *", pasteText);
  click("dev-tab-upload");
  fireEvent.change(screen.getByTestId("upload-file-input"), {
    target: { files: [new NodeFile([pasteText], "saved.md")] },
  });
  switchAway();
  expect(screen.getByRole("button", { name: "Xóa tệp saved.md" })).toBeTruthy();
  expect(input(/Chủ đề quan tâm/).value).toBe("vector search");
  click("dev-tab-paste");
  expect(input(/Tiêu đề/).value).toBe("Saved article");
  expect(input("Nội dung *").value).toBe(pasteText);
  click("paste-mode-text");
  expect(input("Nội dung văn bản nguồn").value).toBe(pasteText);

  click("dev-reset-inputs-btn");
  expect(input("Nội dung văn bản nguồn").value).toBe("");
  expect(input(/Chủ đề quan tâm/).value).toBe("RAG, LLM evaluation");
  click("paste-mode-articles");
  expect(input(/Tiêu đề/).value).toBe("");
  click("dev-tab-upload");
  expect(screen.queryByRole("button", { name: "Xóa tệp saved.md" })).toBeNull();
  click("dev-tab-paste");
  click("paste-mode-text");
  fill("Nội dung văn bản nguồn", pasteText);
  click("dev-exit-btn");
  await openDev();
  click("dev-tab-inputs");
  expect(input("Nội dung văn bản nguồn").value).toBe("");
});

it.each(["model", "api-key", "base-url", "mode"] as const)(
  "aborts the old BYOK probe on %s changes and applies only the latest reply (FE-33)",
  async (field) => {
    const probes: { signal: AbortSignal; reply: (model: string) => void }[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/health") return Promise.resolve(Response.json(health(true)));
      if (url === "/api/corpus/stats") return Promise.resolve(Response.json(sampleCorpusStats));
      if (url.startsWith("/api/discover")) return Promise.resolve(Response.json(makeDiscoverResponse()));
      if (url !== "/api/byok/probe" || !init?.signal) throw new Error(`Unexpected fetch: ${url}`);
      const signal = init.signal;
      return new Promise<Response>((resolve) => probes.push({
        signal,
        reply: (model) => resolve(Response.json({
          ok: true, provider_host: "example.com", model, model_listed: true, latency_ms: 10,
        })),
      }));
    }));
    render(<App />);
    await openDev();
    openByok();
    fireEvent.change(screen.getByTestId("byok-api-key-input"), { target: { value: "fixture-key-for-test-only" } });
    click("byok-probe-btn");
    if (field === "mode") {
      click("engine-option-local");
      click("engine-option-byok");
    } else {
      const value = { model: "new-model", "api-key": "replacement-test-fixture", "base-url": "https://example.com" }[field];
      fireEvent.change(screen.getByTestId(`byok-${field}-input`), { target: { value } });
    }
    expect(probes[0].signal.aborted).toBe(true);
    click("byok-probe-btn");
    expect(probes).toHaveLength(2);
    await act(async () => probes[0].reply("stale-probe"));
    expect(screen.queryByTestId("byok-probe-status")).toBeNull();
    expect(screen.getByTestId<HTMLButtonElement>("byok-probe-btn").disabled).toBe(true);
    await act(async () => probes[1].reply("current-probe"));
    expect(screen.getByTestId("byok-probe-status").textContent).toContain("current-probe");
  },
);

it("keeps the collapsed AI status accessible and expands the rail for theme and Studio actions (FE-35)", async () => {
  mockApi(true);
  render(<App />);
  await screen.findByTestId("dev-studio-btn");
  const shell = screen.getByTestId("app-shell");

  click("rail-collapse-btn");
  expect(shell.className).toContain("rail-collapsed");
  const aiStatus = screen.getByRole("status", { name: "AI Máy chủ (Mặc định)" });
  expect(aiStatus.getAttribute("title")).toBe("AI Máy chủ (Mặc định)");
  click("rail-ai-status");
  expect(shell.className).toContain("rail-collapsed");
  expect(screen.queryByTestId("byok-modal")).toBeNull();
  click("theme-collapsed-btn");
  expect(shell.className).not.toContain("rail-collapsed");
  click("theme-btn-dark");
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

  click("rail-collapse-btn");
  expect(shell.className).toContain("rail-collapsed");
  click("dev-studio-btn");
  expect(shell.className).not.toContain("rail-collapsed");
  expect(screen.getByTestId("dev-studio-workspace")).toBeTruthy();
});

it("uses natural Vietnamese headings and explanations without SSRF or 0-based jargon in User UI and Dev Studio (FE-36)", async () => {
  mockApi(true);
  render(<App />);
  await screen.findByTestId("dev-studio-btn");

  for (const nav of ["rail-nav-discover", "rail-nav-sources", "rail-nav-profile"] as const) {
    click(nav);
    const title = screen.getByTestId("topbar-title").textContent ?? "";
    expect(title).not.toMatch(/SSRF|0-based/i);
  }

  await openDev();
  const forbiddenEnglish = [
    /ENGINEERING CONSOLE/i,
    /SEPARATED FROM USER WORKSPACE/i,
    /Runtime & Ablation Parameters/i,
    /LangGraph Node Toggles/i,
    /Trace & Latency Inspector/i,
    /Node Latency Waterfall/i,
    /Redacted Execution Trace/i,
    /Claim Verification Annotations/i,
    /ADLC \/ SDLC Evaluation Dashboard/i,
    /Supported vs Contradicted Ratio/i,
    /Average Latency Across Runs/i,
    /Mean pipeline latency/i,
    /Avg Latency:/i,
    /Dev Only — Paste/i,
  ];
  const checkClean = (text: string) => {
    for (const pattern of forbiddenEnglish) {
      expect(text).not.toMatch(pattern);
    }
  };

  checkClean(screen.getByTestId("topbar-title").textContent ?? "");
  checkClean(screen.getByTestId("dev-studio-workspace").textContent ?? "");

  await submit("dev-quick-run-btn");
  for (const tab of ["dev-tab-overrides", "dev-tab-inputs", "dev-tab-annotations", "dev-tab-trace", "dev-tab-adlc", "dev-tab-storage"] as const) {
    click(tab);
    checkClean(screen.getByTestId("dev-studio-workspace").textContent ?? "");
  }
});

it("sends article_ids from User UI and defaults InputComposer top_k to 5 with range 1-20", async () => {
  const { runs } = mockApi(true);
  render(<App />);
  await submit();
  const userRequest = JSON.parse(String(runs.mock.calls[0][0].body)) as BriefRequest;
  expect(userRequest.article_ids).toEqual(["a_disc_1"]);
  expect(userRequest.inputs).toBeUndefined();

  await openDev();
  click("dev-tab-inputs");
  const topKInput = screen.getByLabelText("top_k (1–20)") as HTMLInputElement;
  expect([topKInput.value, topKInput.min, topKInput.max]).toEqual(["5", "1", "20"]);
  fireEvent.change(screen.getByLabelText("Nội dung văn bản nguồn"), { target: { value: pasteText } });
  click("dev-submit-inputs-btn");
  await waitFor(() => expect(runs).toHaveBeenCalledTimes(2));
  const devRequest = JSON.parse(String(runs.mock.calls[1][0].body)) as BriefRequest;
  expect(devRequest.options?.top_k).toBe(5);
});

it("shows localized error_kind messaging in User UI and renders raw error_kind as plain text only in Dev Studio", async () => {
  const rateLimitSse = encodeFrames([
    ["error", {
      error: {
        code: "provider_error",
        message: "Rate limit hit.",
        stage: "writer",
        error_kind: "rate_limit",
      },
    }],
    ["done", { status: "failed", duration_ms: 25 }],
  ]);
  const xssKindSse = encodeFrames([
    ["error", {
      error: {
        code: "provider_error",
        message: "Custom failure.",
        stage: "verifier",
        error_kind: "<img src=x onerror=alert(1)>",
      },
    }],
    ["done", { status: "failed", duration_ms: 25 }],
  ]);
  const traceResult = makeResult();
  traceResult.trace = [{
    stage: "writer",
    status: "failed",
    message: "Provider throttled",
    duration_ms: 42,
    timestamp: traceResult.created_at,
    code: "provider_error",
    error_kind: "rate_limit",
  }];

  mockApi(true, vi.fn()
    .mockImplementationOnce(() => new Response(rateLimitSse))
    .mockImplementationOnce(() => new Response(rateLimitSse))
    .mockImplementationOnce(() => new Response(xssKindSse))
    .mockImplementationOnce(() => new Response(sseForResult(traceResult))));

  render(<App />);
  await verifyFirstDiscoverCard();
  const userBanner = await screen.findByTestId("error-banner");
  expect(userBanner.textContent).toContain("giới hạn tốc độ (429)");
  expect(userBanner.textContent).not.toContain("rate_limit");
  expect(screen.queryByTestId("dev-error-kind")).toBeNull();

  await openDev();
  click("dev-quick-run-btn");
  const devBanner = await screen.findByTestId("dev-error-banner");
  expect(devBanner.textContent).toContain("giới hạn tốc độ (429)");
  expect(screen.getByTestId("dev-error-kind").textContent).toContain("rate_limit");

  click("dev-quick-run-btn");
  await waitFor(() =>
    expect(screen.getByTestId("dev-error-kind").textContent).toContain("<img src=x onerror=alert(1)>"),
  );
  expect(screen.getByTestId("dev-error-banner").querySelector("img")).toBeNull();

  await submit("dev-quick-run-btn");
  click("dev-tab-trace");
  expect(screen.getByTestId("dev-trace-pre").textContent).toContain("error_kind=rate_limit");
});

it("sends web.respect_robots: false from URL composer only when checked and never for followed feeds", async () => {
  const { runs } = mockApi(true);
  render(<App />);

  // Dev Studio quick run (followed feeds) never sends respect_robots
  await openDev();
  await submit("dev-quick-run-btn");
  const followedReq = JSON.parse(String(runs.mock.calls[0][0].body)) as BriefRequest;
  expect(followedReq.inputs?.[0]).not.toHaveProperty("respect_robots");

  // Dev Studio URL composer
  click("dev-tab-inputs");
  click("dev-tab-web");

  const checkbox = screen.getByTestId<HTMLInputElement>("web-ignore-robots-checkbox");
  expect(checkbox.checked).toBe(false);
  expect(screen.getByText(/Bỏ qua robots\.txt cho các URL tôi chọn/)).toBeTruthy();
  const helperId = checkbox.getAttribute("aria-describedby");
  expect(helperId).toBeTruthy();
  expect(document.getElementById(helperId!)?.textContent).toMatch(/SSRF/i);

  fireEvent.change(screen.getByLabelText(/Danh sách URL bài viết/), {
    target: { value: "https://example.com/article-1" },
  });

  // Unchecked submission omits respect_robots
  click("dev-submit-inputs-btn");
  await waitFor(() => expect(runs).toHaveBeenCalledTimes(2));
  const defaultUrlReq = JSON.parse(String(runs.mock.calls[1][0].body)) as BriefRequest;
  expect(defaultUrlReq.inputs?.[0]).toEqual({
    origin_type: "web",
    urls: ["https://example.com/article-1"],
    crawl: "fetch",
  });
  expect(defaultUrlReq.inputs?.[0]).not.toHaveProperty("respect_robots");

  // Checked submission sends respect_robots: false
  fireEvent.click(checkbox);
  expect(checkbox.checked).toBe(true);
  click("dev-submit-inputs-btn");
  await waitFor(() => expect(runs).toHaveBeenCalledTimes(3));
  const ignoreRobotsReq = JSON.parse(String(runs.mock.calls[2][0].body)) as BriefRequest;
  expect(ignoreRobotsReq.inputs?.[0]).toEqual({
    origin_type: "web",
    urls: ["https://example.com/article-1"],
    crawl: "fetch",
    respect_robots: false,
  });
});

it("shows no warning banner when corpus_miss/content_too_short are only in trace, while keeping warning map entries", async () => {
  const cleanResult = makeResult();
  cleanResult.warnings = [];
  cleanResult.trace = [
    {
      stage: "ingest",
      status: "ok",
      message: "Ingested 12 articles; 3 short items skipped; 1 corpus fallback",
      duration_ms: 20,
      timestamp: cleanResult.created_at,
    },
  ];
  const zeroYieldResult = makeResult();
  zeroYieldResult.warnings = ["corpus_miss", "content_too_short"];

  mockApi(
    false,
    vi
      .fn()
      .mockImplementationOnce(() => new Response(sseForResult(cleanResult)))
      .mockImplementationOnce(() => new Response(sseForResult(zeroYieldResult))),
  );

  render(<App />);
  await submit();
  expect(screen.queryByTestId("stepper-warnings")).toBeNull();

  click("detail-back-btn");
  await verifyFirstDiscoverCard();
  const warningBanner = await screen.findByTestId("stepper-warnings");
  expect(warningBanner.textContent).toContain("corpus_miss");
  expect(warningBanner.textContent).toContain("content_too_short");
});
