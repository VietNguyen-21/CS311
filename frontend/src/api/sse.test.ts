import { describe, expect, it } from "vitest";
import { parseSseStream } from "./sse.ts";
import type { RawSseEvent } from "./sse.ts";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
      } else {
        controller.close();
      }
    },
  });
}

describe("parseSseStream", () => {
  it("handles chunks split mid-line, ignores : ping comments, and parses two frames", async () => {
    const stream = streamFromChunks([
      ": ping\r\n\r\n",
      "id: 0\neven",
      "t: run_started\r\ndata: {\"run_id\":\"run_1\",",
      "\"seq\":0,\"ts\":\"2026-12-16T00:00:00Z\",\"run_mode\":\"local\"}\r",
      "\n\r\n: ping\n\n",
      "id: 1\n",
      "event: node_finished\n",
      "data: {\n",
      "data: \"run_id\":\"run_1\",\"seq\":1,\"node\":\"load\",\"status\":\"ok\"\n",
      "data: }\n\n",
    ]);

    const events: RawSseEvent[] = [];
    const outcome = await parseSseStream(stream, (event) => {
      events.push(event);
    });

    expect(outcome).toEqual({ status: "ended" });
    expect(events).toEqual([
      {
        id: "0",
        event: "run_started",
        data: {
          run_id: "run_1",
          seq: 0,
          ts: "2026-12-16T00:00:00Z",
          run_mode: "local",
        },
      },
      {
        id: "1",
        event: "node_finished",
        data: {
          run_id: "run_1",
          seq: 1,
          node: "load",
          status: "ok",
        },
      },
    ]);
  });

  it("stops cleanly on AbortSignal abort without rejecting", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode('id: 0\nevent: node_started\ndata: {"node":"ingest"}\n\n'),
        );
      },
    });

    const events: RawSseEvent[] = [];
    const outcome = await parseSseStream(
      stream,
      (event) => {
        events.push(event);
        controller.abort();
      },
      controller.signal,
    );

    expect(outcome).toEqual({ status: "aborted" });
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("node_started");
  });
});
