import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, streamBrief } from "../api/client.ts";
import { isAbortError } from "../api/sse.ts";
import type { BriefResult, ByokConfig, OutputLanguage } from "../api/types.ts";
import {
  applyStreamFrame,
  createCompletedStateFromResult,
  createInitialRunState,
  createRunningState,
  finishRun,
} from "./pipelineState.ts";
import type { PipelineRunState } from "./pipelineState.ts";
import { computeTotalLatencyMs, countResultClaims } from "./presets.ts";
import type { SessionRunRecord } from "./presets.ts";
import type { SubmitBriefPayload } from "./requestBuilder.ts";

export function useRunSession(
  source: SessionRunRecord["source"],
  notify: (message: string) => void,
  options?: {
    accountId?: string | null;
    getAccessToken?: () => string | null;
    onRunCompleted?: (result: BriefResult) => void;
    onRunError?: (error: { code: string; status: number | null; stage: string | null }) => void;
  },
) {
  const [runState, setRunState] = useState<PipelineRunState>(createInitialRunState);
  const [sessionHistory, setSessionHistory] = useState<SessionRunRecord[]>([]);
  const runAbortRef = useRef<AbortController | null>(null);
  const accountId = options?.accountId ?? null;
  const previousAccountId = useRef(accountId);
  const getAccessTokenRef = useRef(options?.getAccessToken);
  const onRunCompletedRef = useRef(options?.onRunCompleted);
  const onRunErrorRef = useRef(options?.onRunError);
  getAccessTokenRef.current = options?.getAccessToken;
  onRunCompletedRef.current = options?.onRunCompleted;
  onRunErrorRef.current = options?.onRunError;
  const result = getCompletedResult(runState);
  const selectedResultRef = useRef(result);

  useLayoutEffect(() => {
    selectedResultRef.current = result;
    return () => { selectedResultRef.current = null; };
  }, [result]);

  useEffect(() => () => runAbortRef.current?.abort(), []);

  const detachRun = useCallback(() => {
    const controller = runAbortRef.current;
    runAbortRef.current = null;
    controller?.abort();
  }, []);

  useLayoutEffect(() => {
    if (previousAccountId.current === accountId) return;
    previousAccountId.current = accountId;
    detachRun();
    setRunState(createInitialRunState());
    setSessionHistory([]);
  }, [accountId, detachRun]);

  const handleCancelRun = () => {
    if (!runAbortRef.current) return;
    detachRun();
    setRunState((prev) => finishRun(prev, "cancelled"));
    notify("Đã hủy tiến trình kiểm chứng.");
  };

  const reportInvalidRequest = (message: string | null = null) => {
    detachRun();
    setRunState({
      ...createInitialRunState(),
      phase: "failed",
      error: { code: "invalid_request", message: "", stage: null },
      localValidationMessage: message,
    });
  };

  const restoreRun = (record: SessionRunRecord) => {
    if (record.source !== source || !sessionHistory.includes(record)) return;
    detachRun();
    setRunState(record.state);
    notify(`Đã mở lại bản tin “${record.profileName}” (${record.runId}).`);
  };

  const restoreBriefResult = (briefResult: BriefResult, engineLabel?: string) => {
    detachRun();
    setRunState(createCompletedStateFromResult(briefResult, engineLabel ?? null));
    notify(`Đã mở lại bản tin “${briefResult.profile.name}” (${briefResult.run_id}).`);
  };

  const executeStream = async (
    payload: SubmitBriefPayload,
    meta: {
      profileId: string;
      profileName: string;
      days: number;
      language: OutputLanguage;
      engineLabel: string;
    },
    byok?: ByokConfig,
  ) => {
    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;

    let latestState = createRunningState(
      byok ? "byok" : "local",
      meta.engineLabel,
    );
    setRunState(latestState);

    try {
      const accessToken = getAccessTokenRef.current
        ? getAccessTokenRef.current()
        : null;

      const outcome = await streamBrief({
        request: source === "dev" ? { ...payload.request, workspace: source } : payload.request,
        files: payload.files,
        byok,
        accessToken,
        signal: controller.signal,
        onFrame: (frame) => {
          if (runAbortRef.current !== controller || controller.signal.aborted) return;
          latestState = applyStreamFrame(latestState, frame);
          if (latestState.phase !== "completed") setRunState(latestState);
        },
      });

      if (runAbortRef.current !== controller) return;
      if (outcome.status === "aborted" || controller.signal.aborted) {
        latestState = finishRun(latestState, "cancelled");
        setRunState(latestState);
        return;
      }

      const result = getCompletedResult(latestState);
      if (result) {
        const { supported, contradicted } = countResultClaims(result);
        const durationMs = computeTotalLatencyMs(result, latestState.totalDurationMs);
        const { embedding = "lsa", verify = true } = payload.request.options ?? {};
        const pipelineLabel = source === "dev"
          ? `${meta.engineLabel} · ${result.backend}/${embedding}${verify ? "" : "-noverify"}`
          : "server/default";
        const record: SessionRunRecord = {
          id: `${result.run_id}-${Date.now()}`,
          runId: result.run_id,
          createdAt: result.created_at,
          profileId: meta.profileId,
          profileName: meta.profileName,
          days: meta.days,
          language: meta.language,
          runMode: result.run_mode,
          engineLabel: meta.engineLabel,
          source,
          pipelineLabel,
          itemCount: result.items.length,
          supportedCount: supported,
          contradictedCount: contradicted,
          durationMs,
          state: latestState,
        };
        setSessionHistory((prev) => [record, ...prev]);
        setRunState(latestState);
        onRunCompletedRef.current?.(result);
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
          ? {
              code: error.code,
              message: error.message,
              stage: error.stage,
              ...(error.error_kind ? { error_kind: error.error_kind } : {}),
            }
          : {
              code: "transport_error",
              message: "Không thể kết nối tới máy chủ kiểm chứng.",
              stage: null,
            };

      setRunState((prev) => finishRun(prev, "failed", detail));
      onRunErrorRef.current?.({
        code: detail.code,
        status: error instanceof ApiError ? error.status : null,
        stage: detail.stage ?? null,
      });
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
      }
    }
  };

  return {
    runState,
    result,
    notifyResult: (message: string) => {
      if (result && selectedResultRef.current === result) notify(message);
    },
    sessionHistory,
    executeStream,
    handleCancelRun,
    reportInvalidRequest,
    restoreRun,
    restoreBriefResult,
  };
}

function getCompletedResult(state: PipelineRunState) {
  const result = state.result;
  return state.phase === "completed" && result?.status === "completed" && result.run_id === state.runId
    ? result
    : null;
}
