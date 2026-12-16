import { expect, it } from "vitest";
import type { BriefStreamFrame } from "../src/api/types.ts";
import { parseSseStream } from "../src/api/sse.ts";
import { applyStreamFrame, createRunningState } from "../src/lib/pipelineState.ts";
import { encodeFrames, makeResult } from "./fixtures.ts";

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
