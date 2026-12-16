import { AlertTriangle, KeyRound, ShieldCheck, SlidersHorizontal } from "lucide-react";
import type { RefObject } from "react";
import type { Health } from "../api/types.ts";

export type HealthStatus =
  | { kind: "loading" }
  | { kind: "ready"; health: Health }
  | { kind: "error"; message: string };

interface HeaderProps {
  hasByok: boolean;
  byokModel?: string;
  healthState: HealthStatus;
  onOpenByok: (trigger?: HTMLElement | null) => void;
  byokTriggerRef: RefObject<HTMLButtonElement | null>;
}

export function Header({
  hasByok,
  byokModel,
  healthState,
  onOpenByok,
  byokTriggerRef,
}: HeaderProps) {
  const devMode = healthState.kind === "ready" && healthState.health.dev_mode;
  const degraded =
    healthState.kind === "ready" && healthState.health.status === "degraded";

  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-bg text-accent">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1
                className="truncate font-serif text-lg font-bold tracking-tight text-ink sm:text-xl"
                translate="no"
              >
                VeriBrief
              </h1>
              {devMode && (
                <span
                  className="rounded border border-warning-border bg-warning-bg px-1.5 py-0.5 font-mono text-[11px] font-medium text-warning"
                  translate="no"
                >
                  DEV
                </span>
              )}
            </div>
            <p className="truncate text-xs text-ink-muted">
              Bàn kiểm chứng bản tin theo câu nguồn
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {healthState.kind === "error" && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-md border border-contradicted-border bg-contradicted-bg px-2.5 py-1 text-xs font-medium text-contradicted"
              title={healthState.message}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Mất kết nối API</span>
            </span>
          )}

          {degraded && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 rounded-md border border-warning-border bg-warning-bg px-2.5 py-1 text-xs font-medium text-warning"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Lưu trữ hạn chế</span>
            </span>
          )}

          <span
            data-testid="mode-badge"
            className={
              hasByok
                ? "inline-flex items-center gap-1.5 rounded-md border border-accent/30 bg-accent-soft px-2.5 py-1.5 text-xs font-medium text-accent"
                : "inline-flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs font-medium text-ink-muted"
            }
          >
            {hasByok ? (
              <>
                <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Chế độ BYOK</span>
                {byokModel && (
                  <span
                    className="hidden max-w-[140px] truncate font-mono text-[11px] text-accent/80 sm:inline"
                    translate="no"
                  >
                    · {byokModel}
                  </span>
                )}
              </>
            ) : (
              <span>Chế độ Local (Miễn phí)</span>
            )}
          </span>

          <button
            ref={byokTriggerRef}
            type="button"
            data-testid="byok-open-btn"
            aria-haspopup="dialog"
            onClick={(event) => onOpenByok(event.currentTarget)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-2 text-xs font-medium text-ink transition-colors duration-150 hover:border-ink/30 hover:bg-bg sm:min-h-[36px] sm:text-sm"
          >
            <SlidersHorizontal className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            <span>Cấu hình BYOK</span>
          </button>
        </div>
      </div>
    </header>
  );
}
