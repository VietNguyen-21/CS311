import { expect, it } from "vitest";
import type { BriefStreamFrame } from "../src/api/types.ts";
import { parseSseStream } from "../src/api/sse.ts";
import { applyStreamFrame, createRunningState } from "../src/lib/pipelineState.ts";
import { encodeFrames, makeResult } from "./fixtures.ts";

it.each([
  ["run_started", undefined],
  ["node_started", null],
  ["node_finished", ""],
  ["warning", " "],
  ["result", null],
  ["error", 42],
  ["done", undefined],
] as const)("rejects an invalid identity on %s", (event, runId) => {
  // Parsed JSON is untrusted even though the client projects it to the DTO.
  const raw = JSON.parse(JSON.stringify({ event, data: { run_id: runId } })) as BriefStreamFrame;
  const failed = applyStreamFrame(createRunningState("local"), raw);
  expect(failed).toMatchObject({
    phase: "failed", runId: null, result: null, error: { code: "stream_incomplete" },
  });
});

it.each(["different run ID on done", "duplicate result"] as const)(
  "discards buffered output and fails on %s",
  (violation) => {
    const result = makeResult();
    const frameMeta = { run_id: result.run_id, seq: 0, ts: result.created_at };
    const ingest: BriefStreamFrame = {
      event: "node_started", id: "0", data: { ...frameMeta, node: "ingest", round: null },
    };
    const firstResult: BriefStreamFrame = {
      event: "result", id: "1", data: { ...result, ...frameMeta, seq: 1 },
    };
    const done: BriefStreamFrame = {
      event: "done", id: "3", data: { ...frameMeta, seq: 3, status: "completed", duration_ms: 200 },
    };
    const running = applyStreamFrame(createRunningState("local"), ingest);
    expect(running.runId).toBe(result.run_id);
    const buffered = applyStreamFrame(running, firstResult);
    expect(buffered.result).toEqual(result);

    const invalidFrame: BriefStreamFrame = violation === "different run ID on done"
      ? { ...done, data: { ...done.data, run_id: "run_other" } }
      : { ...firstResult, id: "2", data: { ...firstResult.data, seq: 2 } };
    const failed = applyStreamFrame(buffered, invalidFrame);
    expect(failed).toMatchObject({
      phase: "failed", runId: result.run_id, result: null, error: { code: "stream_incomplete" },
    });
    expect(applyStreamFrame(failed, done)).toBe(failed);

    const completed = applyStreamFrame(buffered, done);
    expect(completed.phase).toBe("completed");
    expect(applyStreamFrame(completed, invalidFrame)).toBe(completed);
  },
);

it("preserves pre-announcement ingest progress and marks unused nodes skipped", async () => {
  const stream = new Response(encodeFrames([
    ["node_started", { node: "ingest", round: null }],
    ["node_finished", { node: "ingest", round: null, status: "ok", duration_ms: 137, message: "Ingested" }],
    ["run_started", {
      run_mode: "local", backend: "local", verification_backend: "local",
      input_articles: 2, nodes: ["ingest", "editor", "finalize"],
    }],
    ["node_started", { node: "finalize", round: null }],
    ["node_finished", { node: "finalize", round: null, status: "ok", duration_ms: 5, message: "Done" }],
    ["result", makeResult()],
    ["done", { status: "completed", duration_ms: 200 }],
  ])).body!;
  let state = createRunningState("local");
  await parseSseStream(stream, (event) => {
    state = applyStreamFrame(state, event as BriefStreamFrame);
  });
  expect(state.phase).toBe("completed");
  expect(state.steps).toMatchObject([
    { node: "ingest", status: "ok", durationMs: 137, message: "Ingested" },
    { node: "editor", status: "skipped", durationMs: null },
    { node: "finalize", status: "ok", durationMs: 5 },
  ]);
});
