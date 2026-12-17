import type {
  BriefResult,
  BriefStreamFrame,
  ErrorDetail,
  NodeName,
  RunMode,
} from "../api/types.ts";
import { DEFAULT_PIPELINE_NODES } from "./messages.ts";

export type StepStatus = "pending" | "running" | "ok" | "failed" | "skipped" | "cancelled";

export interface StepState {
  node: NodeName;
  status: StepStatus;
  round: number | null;
  durationMs: number | null;
  message: string;
}

export interface StreamWarning {
  id: string;
  code: string;
  message: string;
  stage: string | null;
}

export type RunPhase = "idle" | "running" | "completed" | "failed" | "cancelled";

export interface PipelineRunState {
  phase: RunPhase;
  runId: string | null;
  runMode: RunMode | null;
  submittedByok: boolean;
  engineLabel: string | null;
  backend: string | null;
  verificationBackend: string | null;
  inputArticles: number | null;
  steps: StepState[];
  warnings: StreamWarning[];
  result: BriefResult | null;
  error: ErrorDetail | null;
  localValidationMessage: string | null;
  totalDurationMs: number | null;
}

const STREAM_INCOMPLETE_ERROR: ErrorDetail = {
  code: "stream_incomplete",
  message: "",
  stage: null,
};

function makeStep(node: NodeName): StepState {
  return {
    node,
    status: "pending",
    round: null,
    durationMs: null,
    message: "",
  };
}

export function createInitialRunState(): PipelineRunState {
  return {
    phase: "idle",
    runId: null,
    runMode: null,
    submittedByok: false,
    engineLabel: null,
    backend: null,
    verificationBackend: null,
    inputArticles: null,
    steps: DEFAULT_PIPELINE_NODES.map(makeStep),
    warnings: [],
    result: null,
    error: null,
    localValidationMessage: null,
    totalDurationMs: null,
  };
}

export function createRunningState(
  runMode: RunMode,
  engineLabel: string | null = null,
): PipelineRunState {
  return {
    ...createInitialRunState(),
    phase: "running",
    runMode,
    submittedByok: runMode === "byok",
    engineLabel,
  };
}

export function createCompletedStateFromResult(
  result: BriefResult,
  engineLabel: string | null = null,
): PipelineRunState {
  const traceByStage = new Map<string, { status: string; durationMs: number; message: string }>();
  for (const row of result.trace) {
    traceByStage.set(row.stage, {
      status: row.status,
      durationMs: Number(row.duration_ms) || 0,
      message: row.message,
    });
  }

  const steps: StepState[] = DEFAULT_PIPELINE_NODES.map((node) => {
    const trace = traceByStage.get(node);
    if (!trace) {
      return {
        node,
        status: "skipped",
        round: null,
        durationMs: null,
        message: "",
      };
    }
    return {
      node,
      status: trace.status === "failed" ? "failed" : "ok",
      round: null,
      durationMs: trace.durationMs,
      message: trace.message,
    };
  });

  const metricDuration =
    typeof result.metrics.duration_ms === "number" && Number.isFinite(result.metrics.duration_ms)
      ? result.metrics.duration_ms
      : result.trace.reduce((sum, row) => sum + (Number(row.duration_ms) || 0), 0);

  return {
    phase: "completed",
    runId: result.run_id,
    runMode: result.run_mode,
    submittedByok: result.run_mode === "byok",
    engineLabel,
    backend: result.backend,
    verificationBackend: result.verification_backend,
    inputArticles: result.sources.length,
    steps,
    warnings: [],
    result,
    error: null,
    localValidationMessage: null,
    totalDurationMs: metricDuration > 0 ? metricDuration : null,
  };
}

function upsertStep(
  steps: StepState[],
  node: NodeName,
  updater: (prev: StepState) => StepState,
): StepState[] {
  const index = steps.findIndex((item) => item.node === node);
  if (index === -1) {
    return [...steps, updater(makeStep(node))];
  }
  const next = steps.slice();
  next[index] = updater(steps[index]);
  return next;
}

export function finishRun(
  state: PipelineRunState,
  phase: "completed" | "failed" | "cancelled",
  error: ErrorDetail | null = null,
  totalDurationMs = state.totalDurationMs,
): PipelineRunState {
  if (state.phase !== "running") return state;

  return {
    ...state,
    phase,
    error,
    totalDurationMs,
    result: phase === "completed" ? state.result : null,
    steps: state.steps.map((step) => {
      if (step.status === "running") {
        return { ...step, status: phase === "cancelled" ? "cancelled" : "failed" };
      }
      if (phase === "completed" && step.status === "pending") {
        return { ...step, status: "skipped" };
      }
      return step;
    }),
  };
}

export function applyStreamFrame(
  state: PipelineRunState,
  frame: BriefStreamFrame,
): PipelineRunState {
  if (state.phase !== "running") return state;

  const runId = frame.data?.run_id;
  if (
    typeof runId !== "string" ||
    runId.trim().length === 0 ||
    (state.runId !== null && state.runId !== runId) ||
    (frame.event === "result" && state.result !== null)
  ) {
    return finishRun(state, "failed", STREAM_INCOMPLETE_ERROR);
  }
  if (state.runId === null) state = { ...state, runId };

  switch (frame.event) {
    case "run_started": {
      const nodes =
        frame.data.nodes.length > 0 ? frame.data.nodes : DEFAULT_PIPELINE_NODES;
      return {
        ...state,
        runMode: frame.data.run_mode,
        backend: frame.data.backend,
        verificationBackend: frame.data.verification_backend,
        inputArticles: frame.data.input_articles,
        steps: nodes.map((node) => state.steps.find((step) => step.node === node) ?? makeStep(node)),
      };
    }

    case "node_started": {
      return {
        ...state,
        steps: upsertStep(state.steps, frame.data.node, (prev) => ({
          ...prev,
          status: "running",
          round: frame.data.round,
        })),
      };
    }

    case "node_finished": {
      return {
        ...state,
        steps: upsertStep(state.steps, frame.data.node, (prev) => ({
          ...prev,
          status: frame.data.status === "failed" ? "failed" : "ok",
          round: frame.data.round,
          durationMs: frame.data.duration_ms,
          message: frame.data.message,
        })),
      };
    }

    case "warning": {
      const id = `${frame.data.seq}-${frame.data.code}`;
      if (state.warnings.some((w) => w.id === id)) {
        return state;
      }
      return {
        ...state,
        warnings: [
          ...state.warnings,
          {
            id,
            code: frame.data.code,
            message: frame.data.message,
            stage: frame.data.stage,
          },
        ],
      };
    }

    case "result": {
      const { seq: _seq, ts: _ts, ...briefResult } = frame.data;
      void _seq;
      void _ts;
      if (briefResult.status !== "completed") {
        return finishRun(state, "failed", STREAM_INCOMPLETE_ERROR);
      }
      return {
        ...state,
        runMode: briefResult.run_mode,
        backend: briefResult.backend,
        verificationBackend: briefResult.verification_backend,
        result: briefResult,
      };
    }

    case "error": {
      const failingStage = frame.data.error.stage;
      const steps = failingStage
        ? state.steps.map((step) =>
            step.node === failingStage && step.status === "running"
              ? { ...step, status: "failed" as const }
              : step,
          )
        : state.steps;
      return {
        ...state,
        steps,
        error: frame.data.error,
      };
    }

    case "done": {
      const { status, duration_ms: duration } = frame.data;
      if (status === "cancelled") return finishRun(state, "cancelled", null, duration);
      if (status === "completed" && state.result && !state.error) {
        return finishRun(state, "completed", null, duration);
      }
      const error = state.error ?? (status === "failed"
        ? { code: "pipeline_error", message: "", stage: null }
        : STREAM_INCOMPLETE_ERROR);
      return finishRun(state, "failed", error, duration);
    }
  }
}
