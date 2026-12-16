import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { BriefStreamFrame } from "../../src/api/types.ts";
import { parseSseStream } from "../../src/api/sse.ts";
import { formatDurationMs } from "../../src/lib/messages.ts";
import { citation, expectActiveSentence, fillPaste } from "./workbench.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const backendUrl = "http://127.0.0.1:8000";
// Send every FastAPI frame as-is, then hold the connection open after done.
const backendScript = `
import asyncio
import uvicorn
from api.index import app

async def delay_stream_eof(scope, receive, send):
    async def relay(message):
        if (
            scope["path"] == "/api/briefs/stream"
            and message["type"] == "http.response.body"
            and not message.get("more_body", False)
        ):
            await asyncio.sleep(0.25)
        await send(message)

    if scope["type"] == "http":
        await app(scope, receive, relay)
    else:
        await app(scope, receive, send)

uvicorn.run(delay_stream_eof, host="127.0.0.1", port=8000)
`;

interface StreamCaptureWindow extends Window {
  briefStreamBytes?: Promise<number[]>;
}

let backend: ChildProcess | undefined;
let dataDir: string | undefined;

test.beforeAll(async () => {
  // Let uv locate the virtual environment, then own the Python process directly.
  const python = execFileSync("uv", ["run", "--offline", "--no-sync", "python", "-c",
    "import sys; print(sys.executable)"], { cwd: root, encoding: "utf8" }).trim();
  dataDir = await mkdtemp(join(tmpdir(), "veribrief-playwright-"));
  const env = {
    ...process.env,
    DATABASE_URL: "",
    VERIBRIEF_DATA_DIR: dataDir,
    PYTHON_DOTENV_DISABLED: "1",
  };
  // The API also builds credentials from request headers only.
  for (const name of ["VERIBRIEF_DEV_MODE", "LLM_API_KEY", "JEV_API_KEY"]) {
    delete (env as NodeJS.ProcessEnv)[name];
  }
  backend = spawn(python, ["-c", backendScript],
    { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  backend.stderr?.on("data", (data: Buffer) => { log += data.toString(); });
  await expect.poll(async () => {
    if (backend?.exitCode !== null) throw new Error(`FastAPI startup failed:\n${log}`);
    if (!log.includes("Uvicorn running on")) return false;
    const response = await fetch(`${backendUrl}/api/health`);
    expect(await response.json()).toMatchObject({
      dev_mode: false, db_configured: false, modes: { local: true },
    });
    return response.ok;
  }, { timeout: 15_000 }).toBe(true);
});

test.afterAll(async () => {
  try {
    if (backend?.pid && backend.exitCode === null && backend.signalCode === null) {
      const exited = once(backend, "exit");
      backend.kill();
      await exited;
    }
  } finally {
    if (dataDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("real Local paste SSE completes and all displayed citations match their source sentences", async ({ page }) => {
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    (window as StreamCaptureWindow).briefStreamBytes = new Promise<number[]>((resolve, reject) => {
      window.fetch = async (...args) => {
        const response = await fetchOriginal(...args);
        if (new URL(response.url).pathname === "/api/briefs/stream") {
          // Keep reading the test branch when the app cancels its reader at done.
          void response.clone().arrayBuffer().then(
            (bytes) => resolve(Array.from(new Uint8Array(bytes))),
            reject,
          );
        }
        return response;
      };
    });
  });
  await page.goto("/");
  await fillPaste(page);
  const [response] = await Promise.all([
    page.waitForResponse("**/api/briefs/stream"),
    page.getByTestId("run-brief-btn").click(),
  ]);
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toMatch(/^text\/event-stream/);
  expect(response.headers()["cache-control"]).toBe("no-cache");
  expect(response.headers()["x-accel-buffering"]).toBe("no");
  expect(Object.keys(response.request().headers()).some((name) => name.startsWith("x-llm-"))).toBe(false);
  const frames: BriefStreamFrame[] = [];
  const bytes = await page.evaluate(() => {
    const capture = (window as StreamCaptureWindow).briefStreamBytes;
    if (!capture) throw new Error("SSE capture init script did not run");
    return capture;
  });
  const stream = new Response(new Uint8Array(bytes)).body;
  if (!stream) throw new Error("FastAPI returned no SSE body");
  await parseSseStream(stream, (event) => { frames.push(event as BriefStreamFrame); });
  expect(frames.at(-1)).toMatchObject({ event: "done", data: { status: "completed" } });
  const result = frames.find((frame) => frame.event === "result")?.data;
  if (!result) throw new Error("Completed SSE stream did not contain a result");
  expect(result).toMatchObject({ run_mode: "local", verified: true });
  const ingestIndex = frames.findIndex((frame) => frame.event === "node_finished" && frame.data.node === "ingest");
  expect(ingestIndex).toBeGreaterThanOrEqual(0);
  expect(ingestIndex).toBeLessThan(frames.findIndex((frame) => frame.event === "run_started"));
  const ingest = frames[ingestIndex];
  if (ingest.event !== "node_finished") throw new Error("Missing ingest duration");
  const ingestStep = page.getByTestId("step-ingest");
  await expect(ingestStep).toHaveAttribute("data-status", "ok");
  await expect(ingestStep.getByText(`· ${formatDurationMs(ingest.data.duration_ms)}`, { exact: true })).toBeVisible();
  await expect(page.getByTestId("step-editor")).toHaveAttribute("data-status", "skipped");
  for (const action of ["copy-md", "download-md", "copy-json", "download-json"]) {
    await expect(page.getByTestId(`export-${action}`)).toBeEnabled();
  }

  let checked = 0;
  for (const item of result.items) {
    for (const claim of [...item.claims, ...item.contradicted_claims]) {
      if (claim.verdict === "contradicted") {
        const toggle = page.getByTestId(`contradicted-toggle-${item.id}`);
        if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
      }
      for (const evidence of claim.evidence) {
        await citation(page, claim.id, evidence).click();
        await expectActiveSentence(page, evidence);
        checked += 1;
      }
    }
  }
  expect(checked).toBeGreaterThan(0);
  await expect(page.locator('button[data-testid^="citation-"]')).toHaveCount(checked);
  await expect(page.getByTestId("dev-options-panel")).toHaveCount(0);
  await expect(page.getByTestId("dev-annotations-panel")).toHaveCount(0);
});
