import { AlertTriangle, CheckCircle2, Circle, Loader2, XCircle } from "lucide-react";
import {
  NODE_LABELS,
  formatDurationMs,
  formatRoundLabel,
  formatWarningMessage,
} from "../lib/messages.ts";
import type { PipelineRunState, StepState } from "../lib/pipelineState.ts";

interface PipelineStepperProps {
  state: PipelineRunState;
}

const STATUS_LABELS: Record<StepState["status"], string> = {
  pending: "chờ",
  running: "đang chạy",
  ok: "xong",
  failed: "lỗi",
};

function buildLiveAnnouncement(state: PipelineRunState): string {
  if (state.phase === "running") {
    const active = state.steps.find((step) => step.status === "running");
    if (active) {
      const roundLabel = formatRoundLabel(active.node, active.round);
      return `Đang chạy bước ${NODE_LABELS[active.node]}${roundLabel ? ` (${roundLabel})` : ""}…`;
    }
    return "Đang khởi chạy tiến trình kiểm chứng…";
  }
  if (state.phase === "completed") {
    return "Đã hoàn tất tiến trình kiểm chứng bản tin.";
  }
  if (state.phase === "cancelled") {
    return "Tiến trình kiểm chứng đã được hủy.";
  }
  if (state.phase === "failed") {
    return "Tiến trình kiểm chứng dừng do gặp lỗi.";
  }
  return "";
}

export function PipelineStepper({ state }: PipelineStepperProps) {
  if (state.phase === "idle") {
    return null;
  }

  const completedCount = state.steps.filter((step) => step.status === "ok").length;
  const totalCount = state.steps.length;

  // Combine SSE warnings with any extra string warnings returned on result.warnings
  const existingKeys = new Set(
    state.warnings.map((w) => `${w.code}:${w.message}`).concat(state.warnings.map((w) => w.code)),
  );
  const resultExtraWarnings = (state.result?.warnings ?? []).filter(
    (entry) => !existingKeys.has(entry),
  );

  const announcement = buildLiveAnnouncement(state);

  return (
    <section
      aria-label="Tiến trình kiểm chứng thời gian thực"
      data-testid="pipeline-stepper"
      className="rounded-lg border border-border bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-serif text-base font-semibold text-ink">
            Tiến trình kiểm chứng
          </h2>
          {state.runId && (
            <span
              className="rounded border border-border bg-bg px-2 py-0.5 font-mono text-xs text-ink-muted"
              translate="no"
            >
              {state.runId}
            </span>
          )}
          {state.runMode && (
            <span className="rounded border border-border bg-bg px-2 py-0.5 font-mono text-xs text-ink-muted">
              {state.runMode === "byok" ? "BYOK" : "Local"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 font-mono text-xs tabular-nums text-ink-muted">
          <span>
            {completedCount}/{totalCount} bước
          </span>
          {state.totalDurationMs !== null && (
            <span className="font-medium text-ink" translate="no">
              {formatDurationMs(state.totalDurationMs)}
            </span>
          )}
        </div>
      </div>

      {/* Screen-reader + subtle visible live status line */}
      <p
        aria-live="polite"
        aria-atomic="true"
        className="mt-1.5 text-xs text-ink-muted"
      >
        {announcement}
      </p>

      <ol className="mt-3.5 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {state.steps.map((step) => {
          const roundLabel = formatRoundLabel(step.node, step.round);
          const durationLabel = formatDurationMs(step.durationMs);

          const cardClass =
            step.status === "running"
              ? "border-accent bg-accent-soft text-ink"
              : step.status === "ok"
                ? "border-supported-border bg-supported-bg/60 text-ink"
                : step.status === "failed"
                  ? "border-contradicted-border bg-contradicted-bg text-contradicted"
                  : "border-border bg-bg/50 text-ink-muted";

          return (
            <li
              key={step.node}
              data-testid={`step-${step.node}`}
              data-status={step.status}
              className={`flex items-start justify-between gap-2 rounded-md border px-3 py-2 transition-colors duration-200 motion-reduce:transition-none ${cardClass}`}
            >
              <div className="flex min-w-0 items-start gap-2">
                <span className="mt-0.5 shrink-0" aria-hidden="true">
                  {step.status === "running" && (
                    <Loader2 className="h-4 w-4 animate-spin text-accent motion-reduce:animate-none" />
                  )}
                  {step.status === "ok" && (
                    <CheckCircle2 className="h-4 w-4 text-supported" />
                  )}
                  {step.status === "failed" && (
                    <XCircle className="h-4 w-4 text-contradicted" />
                  )}
                  {step.status === "pending" && (
                    <Circle className="h-4 w-4 text-ink-muted/50" />
                  )}
                </span>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-ink">
                      {NODE_LABELS[step.node] ?? step.node}
                    </span>
                    {roundLabel && (
                      <span className="rounded bg-surface/90 px-1.5 py-0.5 font-mono text-[11px] text-ink-muted">
                        {roundLabel}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                    <span>{STATUS_LABELS[step.status]}</span>
                    {durationLabel && (
                      <span className="font-mono tabular-nums" translate="no">
                        · {durationLabel}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {(state.warnings.length > 0 || resultExtraWarnings.length > 0) && (
        <div
          aria-label="Cảnh báo trong quá trình chạy"
          className="mt-4 rounded-md border border-warning-border bg-warning-bg px-3.5 py-3"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-warning">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Cảnh báo ({state.warnings.length + resultExtraWarnings.length})
            </span>
          </div>
          <ul className="mt-2 space-y-1.5 text-xs text-warning">
            {state.warnings.map((warning) => (
              <li key={warning.id} className="leading-relaxed">
                <span
                  className="mr-1.5 rounded bg-surface/80 px-1.5 py-0.5 font-mono text-[11px]"
                  translate="no"
                >
                  {warning.code}
                </span>
                <span>{formatWarningMessage(warning.code, warning.message)}</span>
              </li>
            ))}
            {resultExtraWarnings.map((entry, idx) => (
              <li key={`res-warn-${idx}`} className="leading-relaxed">
                <span>{formatWarningMessage(entry, entry)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
