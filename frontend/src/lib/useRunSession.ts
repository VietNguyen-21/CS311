import { useEffect, useRef, useState } from "react";
import { ApiError, streamBrief } from "../api/client.ts";
import { isAbortError } from "../api/sse.ts";
import type { BriefResult, ByokConfig, OutputLanguage } from "../api/types.ts";
import { applyStreamFrame, createInitialRunState, createRunningState, finishRun } from "./pipelineState.ts";
import type { PipelineRunState } from "./pipelineState.ts";
import { computeTotalLatencyMs, countResultClaims } from "./presets.ts";
import type { SessionRunRecord } from "./presets.ts";
import type { SubmitBriefPayload } from "./requestBuilder.ts";

export function useRunSession(byok: ByokConfig, notify: (message: string) => void) {
  const [runState, setRunState] = useState<PipelineRunState>(createInitialRunState);
  const [activeResult, setActiveResult] = useState<BriefResult | null>(null);
  const [sessionHistory, setSessionHistory] = useState<SessionRunRecord[]>([]);
  const runAbortRef = useRef<AbortController | null>(null);
  const hasByok = byok.apiKey.trim().length > 0;

  useEffect(() => () => runAbortRef.current?.abort(), []);

  const handleCancelRun = () => {
    const controller = runAbortRef.current;
    if (controller) {
      controller.abort();
      runAbortRef.current = null;
    }
    setRunState((prev) => finishRun(prev, "cancelled"));
    notify("Đã hủy tiến trình kiểm chứng.");
  };

  const executeStream = async (
    payload: SubmitBriefPayload,
    meta: {
      source: "user" | "dev";
      profileId: string;
      profileName: string;
      days: number;
      language: OutputLanguage;
      pipelineLabel: string;
    },
  ) => {
    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;

    let latestState = createRunningState(hasByok ? "byok" : "local");
    setRunState(latestState);

    try {
      const outcome = await streamBrief({
        request: payload.request,
        files: payload.files,
        byok: hasByok ? byok : undefined,
        signal: controller.signal,
        onFrame: (frame) => {
          if (controller.signal.aborted) return;
          latestState = applyStreamFrame(latestState, frame);
          setRunState(latestState);
        },
      });

      if (outcome.status === "aborted" && runAbortRef.current === controller) {
        latestState = finishRun(latestState, "cancelled");
        setRunState(latestState);
        return;
      }

      if (latestState.phase === "completed" && latestState.result) {
        const result = latestState.result;
        setActiveResult(result);
        const { supported, contradicted } = countResultClaims(result);
        const durationMs = computeTotalLatencyMs(result, latestState.totalDurationMs);
        const record: SessionRunRecord = {
          id: `${result.run_id}-${Date.now()}`,
          runId: result.run_id,
          createdAt: result.created_at,
          profileId: meta.profileId,
          profileName: meta.profileName,
          days: meta.days,
          language: meta.language,
          runMode: result.run_mode,
          source: meta.source,
          pipelineLabel: meta.pipelineLabel,
          itemCount: result.items.length,
          supportedCount: supported,
          contradictedCount: contradicted,
          durationMs,
          result,
        };
        setSessionHistory((prev) => [record, ...prev]);
        notify(
          `Hoàn tất tổng hợp (${result.items.length} bài · ${supported} nhận định xác minh).`,
        );
      }
    } catch (error: unknown) {
      if (runAbortRef.current !== controller) return;
      if (controller.signal.aborted || isAbortError(error)) {
        setRunState((prev) => finishRun(prev, "cancelled"));
        return;
      }

      const detail =
        error instanceof ApiError
          ? { code: error.code, message: error.message, stage: error.stage }
          : {
              code: "transport_error",
              message: "Không thể kết nối tới máy chủ kiểm chứng.",
              stage: null,
            };

      setRunState((prev) => finishRun(prev, "failed", detail));
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
      }
    }
  };

  return { runState, setRunState, activeResult, setActiveResult, sessionHistory, executeStream, handleCancelRun };
}
