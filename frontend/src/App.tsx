import { AlertCircle, Ban } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, getHealth, streamBrief } from "./api/client.ts";
import { isAbortError } from "./api/sse.ts";
import type { ByokConfig, OriginType } from "./api/types.ts";
import { ByokModal } from "./components/ByokModal.tsx";
import { DevAnnotationsPanel } from "./components/DevAnnotationsPanel.tsx";
import { FirstLoadEmptyState, ZeroItemsState } from "./components/EmptyState.tsx";
import { Header } from "./components/Header.tsx";
import type { HealthStatus } from "./components/Header.tsx";
import { InputComposer } from "./components/InputComposer.tsx";
import type { SubmitBriefPayload } from "./components/InputComposer.tsx";
import { PipelineStepper } from "./components/PipelineStepper.tsx";
import { SplitWorkbench } from "./components/SplitWorkbench.tsx";
import { formatErrorMessage } from "./lib/messages.ts";
import {
  applyStreamFrame,
  createInitialRunState,
  createRunningState,
} from "./lib/pipelineState.ts";
import type { PipelineRunState } from "./lib/pipelineState.ts";

export function App() {
  const [healthState, setHealthState] = useState<HealthStatus>({ kind: "loading" });
  const [byok, setByok] = useState<ByokConfig>({ apiKey: "" });
  const [byokModalOpen, setByokModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<OriginType>("paste");
  const [runState, setRunState] = useState<PipelineRunState>(createInitialRunState);

  const byokTriggerRef = useRef<HTMLButtonElement>(null);
  const byokOpenerRef = useRef<HTMLElement | null>(null);
  const composerAnchorRef = useRef<HTMLDivElement>(null);
  const runAbortRef = useRef<AbortController | null>(null);

  const handleOpenByok = (trigger?: HTMLElement | null) => {
    byokOpenerRef.current =
      trigger ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null) ??
      byokTriggerRef.current;
    setByokModalOpen(true);
  };

  const hasByok = byok.apiKey.trim().length > 0;
  const devMode = healthState.kind === "ready" && healthState.health.dev_mode === true;
  const isRunning = runState.phase === "running";

  useEffect(() => {
    const controller = new AbortController();

    getHealth(controller.signal)
      .then((health) => {
        if (!controller.signal.aborted) {
          setHealthState({ kind: "ready", health });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) {
          return;
        }
        const message =
          error instanceof ApiError
            ? formatErrorMessage(error.code, error.message)
            : "Không thể kết nối tới máy chủ kiểm chứng (/api/health).";
        setHealthState({ kind: "error", message });
      });

    return () => {
      controller.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      runAbortRef.current?.abort();
    };
  }, []);

  const handleSelectEmptyTab = (tab: OriginType) => {
    setActiveTab(tab);
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    composerAnchorRef.current?.scrollIntoView({
      behavior: reducedMotion ? "auto" : "smooth",
      block: "start",
    });
  };

  const handleCancelRun = () => {
    const controller = runAbortRef.current;
    if (controller) {
      controller.abort();
      runAbortRef.current = null;
    }
    setRunState((prev) =>
      prev.phase === "running"
        ? { ...prev, phase: "cancelled", error: null }
        : prev,
    );
  };

  const handleSubmitBrief = async ({ request, files }: SubmitBriefPayload) => {
    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;

    setRunState(createRunningState(hasByok ? "byok" : "local"));

    try {
      const outcome = await streamBrief({
        request,
        files,
        byok: hasByok ? byok : undefined,
        signal: controller.signal,
        onFrame: (frame) => {
          if (controller.signal.aborted) {
            return;
          }
          setRunState((prev) => applyStreamFrame(prev, frame));
        },
      });

      if (outcome.status === "aborted" || controller.signal.aborted) {
        setRunState((prev) => ({
          ...prev,
          phase: "cancelled",
          error: null,
        }));
      } else {
        setRunState((prev) => {
          if (prev.phase !== "running") {
            return prev;
          }
          if (prev.error) {
            return { ...prev, phase: "failed" };
          }
          return { ...prev, phase: prev.result ? "completed" : "failed" };
        });
      }
    } catch (error: unknown) {
      if (controller.signal.aborted || isAbortError(error)) {
        setRunState((prev) => ({
          ...prev,
          phase: "cancelled",
          error: null,
        }));
        return;
      }

      const detail =
        error instanceof ApiError
          ? { code: error.code, message: error.message, stage: error.stage }
          : {
              code: "internal_error",
              message: "Không thể kết nối tới máy chủ kiểm chứng.",
              stage: null,
            };

      setRunState((prev) => ({
        ...prev,
        phase: "failed",
        error: detail,
      }));
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
      }
    }
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-bg text-ink">
      <div inert={byokModalOpen}>
        <a
          href="#main-workbench"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
        >
          Chuyển đến nội dung chính
        </a>

        <Header
          hasByok={hasByok}
          byokModel={byok.model}
          healthState={healthState}
          onOpenByok={handleOpenByok}
          byokTriggerRef={byokTriggerRef}
        />

        <main
          id="main-workbench"
          className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6"
        >
          <div ref={composerAnchorRef} className="scroll-mt-20">
            <InputComposer
              activeTab={activeTab}
              onTabChange={setActiveTab}
              hasByok={hasByok}
              devMode={devMode}
              isRunning={isRunning}
              hasResult={runState.result !== null}
              onOpenByok={handleOpenByok}
              onSubmit={(payload) => void handleSubmitBrief(payload)}
              onCancel={handleCancelRun}
            />
          </div>

        <PipelineStepper state={runState} />

        {runState.error && (
          <div
            role="alert"
            data-testid="error-banner"
            className="rounded-lg border border-contradicted-border bg-contradicted-bg px-4 py-3.5 text-sm text-contradicted"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">Không thể hoàn tất bản tin</span>
                  <span
                    className="rounded border border-contradicted-border bg-surface px-1.5 py-0.5 font-mono text-xs"
                    translate="no"
                  >
                    {runState.error.code}
                  </span>
                  {runState.error.stage && (
                    <span
                      className="rounded border border-contradicted-border bg-surface px-1.5 py-0.5 font-mono text-xs"
                      translate="no"
                    >
                      giai đoạn: {runState.error.stage}
                    </span>
                  )}
                </div>
                <p className="leading-relaxed">
                  {formatErrorMessage(runState.error.code, runState.error.message)}
                </p>
              </div>
            </div>
          </div>
        )}

        {runState.phase === "cancelled" && (
          <div
            role="status"
            aria-live="polite"
            data-testid="cancelled-banner"
            className="flex items-start gap-2.5 rounded-lg border border-border bg-surface px-4 py-3.5 text-sm text-ink-muted"
          >
            <Ban className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
            <p>
              Đã hủy tiến trình kiểm chứng theo yêu cầu. Bạn có thể điều chỉnh nguồn đầu vào hoặc
              hồ sơ rồi chạy lại bất cứ lúc nào.
            </p>
          </div>
        )}

        {runState.phase === "idle" && (
          <FirstLoadEmptyState onSelectTab={handleSelectEmptyTab} />
        )}

        {runState.phase === "completed" &&
          runState.result !== null &&
          (runState.result.items.length === 0 ? (
            <ZeroItemsState />
          ) : (
            <SplitWorkbench result={runState.result} />
          ))}

        {devMode && runState.result !== null && (
          <DevAnnotationsPanel result={runState.result} />
        )}
        </main>
      </div>

      <ByokModal
        open={byokModalOpen}
        value={byok}
        onSave={(next) => setByok(next)}
        onClear={() => setByok({ apiKey: "" })}
        onClose={() => setByokModalOpen(false)}
        returnFocusRef={byokOpenerRef}
        fallbackFocusRef={byokTriggerRef}
      />
    </div>
  );
}
