// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, streamBrief } from "../src/api/client.ts";
import type { BriefRequest } from "../src/api/types.ts";
import { byokError, pasteText, successfulSse } from "./fixtures.ts";

const request: BriefRequest = {
  profile: { interests: ["RAG"] },
  inputs: [{ origin_type: "paste", text: pasteText }],
};

afterEach(() => vi.unstubAllGlobals());

it("throws typed ApiError for a JSON envelope before SSE starts", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(byokError, { status: 400 })));
  const onFrame = vi.fn();
  const result = streamBrief({ request, onFrame });
  await expect(result).rejects.toBeInstanceOf(ApiError);
  await expect(result).rejects.toMatchObject({ ...byokError.error, status: 400 });
  expect(onFrame).not.toHaveBeenCalled();
});

it("preserves optional error_kind on ApiError from JSON error envelopes", async () => {
  const envelope = {
    error: {
      code: "provider_error",
      message: "Rate limited.",
      stage: "writer",
      error_kind: "rate_limit",
    },
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(envelope, { status: 502 })));
  await expect(streamBrief({ request, onFrame: vi.fn() })).rejects.toMatchObject({
    ...envelope.error,
    status: 502,
  });
});

it.each(["", "   "])("omits all BYOK headers when the key is %j even with model and base URL", async (apiKey) => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(successfulSse()));
  vi.stubGlobal("fetch", fetchMock);
  await streamBrief({
    request, onFrame: vi.fn(), byok: { apiKey, baseUrl: "https://example.com/v1", model: "fixture-model" },
  });
  const [, init] = fetchMock.mock.calls[0];
  expect([...new Headers(init.headers).keys()].filter((name) => name.startsWith("x-llm-"))).toEqual([]);
});

it.each([4_000_000, 4_000_001])("checks the exact serialized multipart body at %i bytes", async (targetSize) => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(successfulSse()));
  vi.stubGlobal("fetch", fetchMock);
  const names = ["một.txt", "hai.txt", "ba.txt", "bốn.txt"];
  const fields = names.map((_, i) => `file_${i}`);
  const upload: BriefRequest = {
    profile: { interests: ["Kiểm chứng"] },
    inputs: fields.map((file_field) => ({ origin_type: "upload", file_field })),
  };
  const empty = new FormData();
  empty.append("request", JSON.stringify(upload));
  for (const [i, field] of fields.entries()) {
    empty.append(field, new File([], names[i], { type: "text/plain" }));
  }
  const overhead = (await new Response(empty).blob()).size;
  const files = Object.fromEntries(fields.map((field, i) => [
    field,
    new File([new Uint8Array(i < 3 ? 1_000_000 : targetSize - 3_000_000 - overhead)], names[i]),
  ]));
  const submitted = streamBrief({ request: upload, files, onFrame: vi.fn() });
  if (targetSize === 4_000_000) {
    await submitted;
    const [, init] = fetchMock.mock.calls[0];
    expect((await new Response(init.body).blob()).size).toBe(targetSize);
    expect(new Headers(init.headers).get("Content-Type")).toMatch(/^multipart\/form-data; boundary=/);
  } else {
    await expect(submitted).rejects.toMatchObject({ code: "payload_too_large", status: 413 });
    expect(fetchMock).not.toHaveBeenCalled();
  }
});

it("passes only the first terminal frame to the caller", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const trailing = successfulSse() + "event: result\ndata: {invalid JSON}\n\n";
      controller.enqueue(new TextEncoder().encode(successfulSse() + trailing));
    },
    cancel,
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)));
  const onFrame = vi.fn();
  await streamBrief({ request, onFrame });
  expect(onFrame.mock.calls.filter(([frame]) => frame.event === "done")).toHaveLength(1);
  expect(onFrame.mock.calls.at(-1)?.[0].event).toBe("done");
  expect(cancel).toHaveBeenCalledOnce();
});

it.each([4_000_000, 4_000_001])("checks JSON request size in UTF-8 at %i bytes", async (targetSize) => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(successfulSse()));
  vi.stubGlobal("fetch", fetchMock);
  const json: BriefRequest = { profile: { interests: ["RAG"] }, inputs: [{ origin_type: "paste", text: "" }] };
  const available = targetSize - new TextEncoder().encode(JSON.stringify(json)).byteLength;
  json.inputs = [{ origin_type: "paste", text: "ả".repeat(Math.floor(available / 3)) + "a".repeat(available % 3) }];
  const submitted = streamBrief({ request: json, onFrame: vi.fn() });
  if (targetSize === 4_000_000) {
    await submitted;
    expect(fetchMock).toHaveBeenCalledOnce();
  } else {
    await expect(submitted).rejects.toMatchObject({ code: "payload_too_large", status: 413 });
    expect(fetchMock).not.toHaveBeenCalled();
  }
});
