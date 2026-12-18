import {
  AlertTriangle,
  Ban,
  Check,
  Circle,
  CircleDot,
  Info,
  Minus,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { USER_DEFAULT_ENGINE_LABEL } from "../lib/llmProviders.ts";
import {
  NODE_LABELS,
  NOTICE_CODES,
  collectDisplayWarnings,
  formatDurationMs,
  formatRoundLabel,
} from "../lib/messages.ts";
import type { PipelineRunState, StepState } from "../lib/pipelineState.ts";
import styles from "./PipelineStepper.module.css";

interface PipelineStepperProps {
  state: PipelineRunState;
  idleEngineLabel?: string;
}

function StepIcon({ status }: { status: StepState["status"] }) {
  switch (status) {
    case "ok":
      return <Check size={13} aria-hidden="true" />;
    case "running":
      return <CircleDot size={13} aria-hidden="true" />;
    case "failed":
      return <XCircle size={13} aria-hidden="true" />;
    case "skipped":
      return <Minus size={13} aria-hidden="true" />;
    case "cancelled":
      return <Ban size={13} aria-hidden="true" />;
    default:
      return <Circle size={12} aria-hidden="true" />;
  }
}

export function PipelineStepper({
  state,
  idleEngineLabel = USER_DEFAULT_ENGINE_LABEL,
}: PipelineStepperProps) {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (state.phase === "running") {
      setExpanded(true);
    } else if (state.phase === "completed") {
      setExpanded(false);
    }
  }, [state.phase]);

  const activeSteps = state.steps.filter((s) => s.status !== "skipped");
  const doneCount = activeSteps.filter((s) => s.status === "ok").length;
  const totalCount = activeSteps.length || state.steps.length;
  const runningStep = state.steps.find((s) => s.status === "running");

  const allWarnings = collectDisplayWarnings(state.warnings, state.result?.warnings);
  const warnings = allWarnings.filter((item) => !NOTICE_CODES.has(item.code));
  const notices = allWarnings.filter((item) => NOTICE_CODES.has(item.code));

  const idle = state.phase === "idle";
  const engineLabel = idle
    ? idleEngineLabel
    : state.engineLabel ??
      (state.runMode === "byok"
        ? `BYOK · ${state.backend || "LLM"}`
        : USER_DEFAULT_ENGINE_LABEL);

  let statusText: string;
  if (state.phase === "idle") {
    statusText = `Sẵn sàng chạy ${state.steps.length} bước LangGraph · ${engineLabel}`;
  } else if (state.phase === "running") {
    if (runningStep) {
      const roundLabel = formatRoundLabel(runningStep.node, runningStep.round);
      statusText = `Đang chạy (${doneCount}/${totalCount}): ${NODE_LABELS[runningStep.node]}${roundLabel ? ` (${roundLabel})` : ""} (${runningStep.node})`;
    } else {
      statusText = `Đang khởi tạo luồng kiểm chứng SSE (${doneCount}/${totalCount})…`;
    }
  } else if (state.phase === "completed") {
    const duration = formatDurationMs(state.totalDurationMs);
    statusText = `Đã hoàn tất ${doneCount}/${totalCount} bước LangGraph · ${engineLabel}${duration ? ` · ${duration}` : ""}`;
  } else if (state.phase === "cancelled") {
    statusText = `Đã hủy tiến trình kiểm chứng (${doneCount}/${totalCount} bước hoàn tất)`;
  } else {
    statusText = `Tiến trình kiểm chứng gặp lỗi (${doneCount}/${totalCount} bước hoàn tất)`;
  }

  const pulseClass =
    state.phase === "running"
      ? "running"
      : state.phase === "failed"
        ? "failed"
        : state.phase === "cancelled"
          ? "cancelled"
          : state.phase === "idle"
            ? "idle"
            : "";

  return (
    <section
      className={`glass-surface sse-panel${expanded ? "" : " collapsed"}`}
      data-testid="pipeline-stepper"
      aria-label="Tiến trình kiểm chứng LangGraph"
      aria-live="polite"
    >
      <div className="sse-header">
        <div className="sse-status">
          <span className={`sse-pulse ${pulseClass}`} aria-hidden="true" />
          <span className="wrap-anywhere" data-testid="stepper-status-text">
            {statusText}
          </span>
        </div>

        <button
          type="button"
          className="btn btn-sm btn-ghost"
          data-testid="stepper-toggle-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? "Thu gọn" : "Xem tiến trình"}
        </button>
      </div>

      {expanded && (
        <div className="sse-steps-grid">
          {state.steps.map((step) => {
            const roundLabel = formatRoundLabel(step.node, step.round);
            const duration = formatDurationMs(step.durationMs);
            const nodeCls =
              step.status === "ok"
                ? "done"
                : step.status === "running"
                  ? "running"
                  : step.status === "failed"
                    ? "failed"
                    : step.status === "skipped"
                      ? "skipped"
                      : step.status === "cancelled"
                        ? "cancelled"
                        : "";

            const statusDetail =
              step.status === "ok"
                ? [roundLabel, duration].filter(Boolean).join(" · ") || "xong"
                : step.status === "running"
                  ? roundLabel || "đang chạy"
                  : step.status === "skipped"
                    ? "bỏ qua"
                    : step.status === "cancelled"
                      ? "đã hủy"
                      : step.status === "failed"
                        ? "lỗi"
                        : "chờ";

            return (
              <div key={step.node} className={styles.card}>
                <div
                  data-testid={`step-${step.node}`}
                  data-status={step.status}
                  className={`sse-node ${nodeCls} ${styles.node}`}
                  title={`${NODE_LABELS[step.node]}${step.message ? ` — ${step.message}` : ""}`}
                >
                  <span className="sse-node-left">
                    <StepIcon status={step.status} />
                    <span className={`sse-node-label ${styles.label}`} translate="no">
                      {step.node}
                    </span>
                  </span>
                  <span className={`sse-node-ms ${styles.detail}`}>{statusDetail}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {warnings.length > 0 && (
        <div
          className="warnings-list"
          data-testid="stepper-warnings"
          aria-label="Cảnh báo trong quá trình chạy"
        >
          <span className="field-label">Cảnh báo ({warnings.length})</span>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "6px" }}>
            {warnings.map((warning) => (
              <li key={warning.key} className="warning-row" role="status">
                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
                <span className="warning-code font-mono" translate="no">
                  {warning.code}
                </span>
                <span className="stepper-row-message wrap-anywhere">{warning.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {notices.length > 0 && (
        <div
          className="notices-list"
          data-testid="stepper-notices"
        >
          <span className="field-label">Lưu ý ({notices.length})</span>
          <ul
            aria-label="Lưu ý trong quá trình chạy"
            style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "6px" }}
          >
            {notices.map((notice) => (
              <li key={notice.key}>
                <div className="notice-row" role="note">
                  <Info size={15} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
                  <span className="notice-code font-mono" translate="no">
                    {notice.code}
                  </span>
                  <span className="stepper-row-message wrap-anywhere">{notice.message}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
