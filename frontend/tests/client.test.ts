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

it.each(["", "   "])("omits all BYOK headers when the key is %j even with model and base URL", async (apiKey) => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(successfulSse()));
  vi.stubGlobal("fetch", fetchMock);
  await streamBrief({
    request, onFrame: vi.fn(), byok: { apiKey, baseUrl: "https://example.com/v1", model: "fixture-model" },
  });
  const [, init] = fetchMock.mock.calls[0];
  expect([...new Headers(init.headers).keys()].filter((name) => name.startsWith("x-llm-"))).toEqual([]);
});
