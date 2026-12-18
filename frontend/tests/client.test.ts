// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import {
  ApiError,
  getCorpusStats,
  getDiscover,
  getStorageStatus,
  postRetrieve,
  refreshDevCorpus,
  streamBrief,
} from "../src/api/client.ts";
import type { BriefRequest } from "../src/api/types.ts";
import {
  byokError,
  makeDiscoverResponse,
  makeRetrieveResponse,
  pasteText,
  successfulSse,
} from "./fixtures.ts";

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

it("fetches corpus stats, dev storage status, and dev corpus refresh with ApiError mapping", async () => {
  const statsPayload = {
    storage_backend: "supabase",
    generated_at: "2026-12-17T10:00:00Z",
    sources: [],
  };
  const statusPayload = {
    coverage: statsPayload,
    tables: { articles: 10, sources: 12, runs: 2, crawl_cache: 5, feedback: 1, profiles: 1 },
    deployment: {
      storage_backend: "supabase",
      db_configured: true,
      supabase_host: "aws-0-example.pooler.supabase.com",
      pooler_port: 6543,
      transaction_pooler: true,
      auth_enabled: true,
      public_supabase_url: "https://example.supabase.co",
      server_keys_status: {
        gemini: "configured",
        groq: "missing",
        openai: "missing",
        cron_secret: "configured",
        service_role: "missing",
      },
    },
  };
  const refreshPayload = {
    fetched: 42,
    inserted: 17,
    updated: 25,
    purged: 9,
    errors: [],
    errors_count: 0,
    duration_ms: 8120.4,
  };

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/corpus/stats" && init?.method === "GET") return Response.json(statsPayload);
    if (url === "/api/dev/storage/status" && init?.method === "GET") return Response.json(statusPayload);
    if (url === "/api/dev/corpus/refresh" && init?.method === "POST") return Response.json(refreshPayload);
    throw new Error(`Unexpected request: ${init?.method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  expect(await getCorpusStats()).toEqual(statsPayload);
  expect(await getStorageStatus()).toEqual(statusPayload);
  expect(await refreshDevCorpus()).toEqual(refreshPayload);

  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: { code: "storage_unavailable", message: "DB unavailable." } }, { status: 503 }),
    ),
  );
  await expect(getCorpusStats()).rejects.toMatchObject({ code: "storage_unavailable", status: 503 });
  await expect(refreshDevCorpus()).rejects.toMatchObject({ code: "storage_unavailable", status: 503 });

  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: { code: "not_found", message: "Dev mode off." } }, { status: 404 }),
    ),
  );
  await expect(getStorageStatus()).rejects.toMatchObject({ code: "not_found", status: 404 });
});

it("serializes every repeatable filter for GET /api/discover", async () => {
  const payload = makeDiscoverResponse("for_you");
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(payload));
  vi.stubGlobal("fetch", fetchMock);

  const res = await getDiscover(
    {
      topic: "for_you",
      days: 7,
      interests: ["rag", "llm"],
      excludes: ["crypto"],
      sourceIds: ["srv-src-hf-0001"],
      languages: ["vi", "en"],
      contentKinds: ["abstract", "release_notes"],
    },
    "token-abc",
  );
  expect(res).toEqual(payload);
  const [url, init] = fetchMock.mock.calls[0];
  const parsed = new URL(url, "http://localhost");
  expect(parsed.pathname).toBe("/api/discover");
  expect(parsed.searchParams.get("topic")).toBe("for_you");
  expect(parsed.searchParams.get("days")).toBe("7");
  expect(parsed.searchParams.getAll("interest")).toEqual(["rag", "llm"]);
  expect(parsed.searchParams.getAll("exclude")).toEqual(["crypto"]);
  expect(parsed.searchParams.getAll("source_id")).toEqual(["srv-src-hf-0001"]);
  expect(parsed.searchParams.getAll("language")).toEqual(["vi", "en"]);
  expect(parsed.searchParams.getAll("content_kind")).toEqual(["abstract", "release_notes"]);
  expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer token-abc");
});

it("sends POST /api/retrieve with optional in-memory BYOK headers and maps 502 rerank error", async () => {
  const payload = makeRetrieveResponse("đánh giá RAG");
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(payload));
  vi.stubGlobal("fetch", fetchMock);

  const res = await postRetrieve({
    request: {
      query: "đánh giá RAG",
      profile: { interests: ["rag"] },
      topic: "for_you",
      options: { days: 7, limit: 10 },
    },
    byok: { apiKey: "fixture-key-for-test-only", model: "gpt-4.1-mini" },
  });
  expect(res).toEqual(payload);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/retrieve");
  expect(new Headers(init?.headers).get("X-LLM-Api-Key")).toBe("fixture-key-for-test-only");
  expect(new Headers(init?.headers).get("X-LLM-Model")).toBe("gpt-4.1-mini");

  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        {
          error: {
            code: "provider_error",
            message: "Rerank failed.",
            stage: "rerank",
            error_kind: "rate_limit",
          },
        },
        { status: 502 },
      ),
    ),
  );
  await expect(
    postRetrieve({ request: { query: "rag" } }),
  ).rejects.toMatchObject({
    code: "provider_error",
    stage: "rerank",
    error_kind: "rate_limit",
    status: 502,
  });
});
