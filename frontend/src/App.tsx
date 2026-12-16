import { AlertCircle, CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, getHealth } from "./api/client.ts";
import { isAbortError } from "./api/sse.ts";
import type { Health } from "./api/types.ts";

type HealthState =
  | { kind: "loading" }
  | { kind: "ready"; health: Health }
  | { kind: "error"; message: string };

export function App() {
  const [state, setState] = useState<HealthState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();

    getHealth(controller.signal)
      .then((health) => {
        if (!controller.signal.aborted) {
          setState({ kind: "ready", health });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) {
          return;
        }
        const message =
          error instanceof ApiError
            ? `${error.code}: ${error.message}`
            : "Không thể kết nối tới máy chủ kiểm chứng (/api/health).";
        setState({ kind: "error", message });
      });

    return () => {
      controller.abort();
    };
  }, []);

  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-accent" aria-hidden="true" />
            <h1 className="font-serif text-xl font-semibold tracking-tight text-ink">
              VeriBrief — Bàn kiểm chứng bản tin
            </h1>
          </div>
          <span className="rounded border border-border bg-bg px-2.5 py-1 font-mono text-xs text-ink-muted">
            Local (Miễn phí)
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-10">
        <section
          aria-label="Trạng thái hệ thống"
          className="rounded-lg border border-border bg-surface p-6"
        >
          <p className="font-mono text-xs uppercase tracking-wider text-ink-muted">
            Trạng thái dịch vụ
          </p>

          {state.kind === "loading" && (
            <div className="mt-3 flex items-center gap-2 text-sm text-ink-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
              <span>Đang kiểm tra kết nối máy chủ…</span>
            </div>
          )}

          {state.kind === "ready" && (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded border border-supported-border bg-supported-bg px-2.5 py-1 text-xs font-medium text-supported">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Máy chủ sẵn sàng ({state.health.status})
                </span>
                <span className="rounded border border-border bg-bg px-2.5 py-1 font-mono text-xs text-ink-muted">
                  v{state.health.version}
                </span>
                <span className="rounded border border-border bg-bg px-2.5 py-1 font-mono text-xs text-ink-muted">
                  local: {state.health.modes.local ? "bật" : "tắt"} · byok:{" "}
                  {state.health.modes.byok ? "bật" : "tắt"}
                </span>
                {state.health.dev_mode && (
                  <span className="rounded border border-warning-border bg-warning-bg px-2.5 py-1 font-mono text-xs text-warning">
                    DEV MODE
                  </span>
                )}
              </div>
              <p className="text-sm text-ink-muted">
                Mọi nhận định xuất bản đều được đối chiếu theo chỉ mục câu nguồn bắt đầu từ 0.
              </p>
            </div>
          )}

          {state.kind === "error" && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded border border-contradicted-border bg-contradicted-bg px-3.5 py-2.5 text-sm text-contradicted"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{state.message}</span>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
