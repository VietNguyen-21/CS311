import type {
  BriefResult,
  BriefStreamFrame,
  ErrorDetail,
  NodeName,
  RunMode,
} from "../api/types.ts";
import { DEFAULT_PIPELINE_NODES } from "./messages.ts";

export type StepStatus = "pending" | "running" | "ok" | "failed";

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
  backend: string | null;
  verificationBackend: string | null;
  inputArticles: number | null;
  steps: StepState[];
  warnings: StreamWarning[];
  result: BriefResult | null;
  error: ErrorDetail | null;
  totalDurationMs: number | null;
}

function makeSteps(nodes: readonly NodeName[]): StepState[] {
  return nodes.map((node) => ({
    node,
    status: "pending",
    round: null,
    durationMs: null,
    message: "",
  }));
}

export function createInitialRunState(): PipelineRunState {
  return {
    phase: "idle",
    runId: null,
    runMode: null,
    backend: null,
    verificationBackend: null,
    inputArticles: null,
    steps: makeSteps(DEFAULT_PIPELINE_NODES),
    warnings: [],
    result: null,
    error: null,
    totalDurationMs: null,
  };
}

export function createRunningState(runMode: RunMode): PipelineRunState {
  return {
    phase: "running",
    runId: null,
    runMode,
    backend: null,
    verificationBackend: null,
    inputArticles: null,
    steps: makeSteps(DEFAULT_PIPELINE_NODES),
    warnings: [],
    result: null,
    error: null,
    totalDurationMs: null,
  };
}

function upsertStep(
  steps: StepState[],
  node: NodeName,
  updater: (prev: StepState) => StepState,
): StepState[] {
  const index = steps.findIndex((item) => item.node === node);
  if (index === -1) {
    return [
      ...steps,
      updater({
        node,
        status: "pending",
        round: null,
        durationMs: null,
        message: "",
      }),
    ];
  }
  const next = steps.slice();
  next[index] = updater(steps[index]);
  return next;
}

export function applyStreamFrame(
  state: PipelineRunState,
  frame: BriefStreamFrame,
): PipelineRunState {
  switch (frame.event) {
    case "run_started": {
      const nodes =
        frame.data.nodes.length > 0 ? frame.data.nodes : DEFAULT_PIPELINE_NODES;
      return {
        ...state,
        phase: "running",
        runId: frame.data.run_id,
        runMode: frame.data.run_mode,
        backend: frame.data.backend,
        verificationBackend: frame.data.verification_backend,
        inputArticles: frame.data.input_articles,
        steps: makeSteps(nodes),
      };
    }

    case "node_started": {
      return {
        ...state,
        runId: state.runId ?? frame.data.run_id,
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
        runId: state.runId ?? frame.data.run_id,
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
      return {
        ...state,
        runId: briefResult.run_id,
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
      const phase: RunPhase =
        frame.data.status === "cancelled"
          ? "cancelled"
          : frame.data.status === "failed"
            ? "failed"
            : "completed";
      return {
        ...state,
        phase,
        totalDurationMs: frame.data.duration_ms,
      };
    }
  }
}
