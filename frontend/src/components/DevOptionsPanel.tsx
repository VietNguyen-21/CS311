import { ChevronDown, ChevronRight, Wrench } from "lucide-react";
import { useState } from "react";
import type { BriefOptions } from "../api/types.ts";

export interface DevOptionsDraft {
  enabled: boolean;
  verify: boolean;
  backend: NonNullable<BriefOptions["backend"]>;
  embedding: NonNullable<BriefOptions["embedding"]>;
  dataset: NonNullable<BriefOptions["dataset"]>;
  deduplicate: boolean;
  history: boolean;
  routing: boolean;
  multi_agent: boolean;
  max_rounds: number;
  candidate_k: number;
  as_of: string;
}

export const INITIAL_DEV_OPTIONS: DevOptionsDraft = {
  enabled: false,
  verify: true,
  backend: "auto",
  embedding: "lsa",
  dataset: "live",
  deduplicate: true,
  history: true,
  routing: true,
  multi_agent: true,
  max_rounds: 2,
  candidate_k: 20,
  as_of: "",
};

interface DevOptionsPanelProps {
  value: DevOptionsDraft;
  onChange: (next: DevOptionsDraft) => void;
}

export function DevOptionsPanel({ value, onChange }: DevOptionsPanelProps) {
  const [expanded, setExpanded] = useState(false);

  const patch = (partial: Partial<DevOptionsDraft>) => {
    onChange({ ...value, enabled: true, ...partial });
  };

  return (
    <section
      data-testid="dev-options-panel"
      aria-label="Tùy chọn nhà phát triển"
      className="rounded-md border border-warning-border bg-warning-bg/60"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-warning"
      >
        <span className="flex items-center gap-2">
          <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Tùy chọn nhà phát triển (VERIBRIEF_DEV_MODE)</span>
        </span>
        {expanded ? (
          <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="space-y-3 border-t border-warning-border px-3.5 py-3 text-xs text-ink">
          <label className="flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              checked={value.enabled}
              onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
              className="h-4 w-4 accent-accent"
            />
            <span>Gửi tham số ghi đè nhà phát triển trong yêu cầu này</span>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="dev-backend" className="block font-medium text-ink-muted">
                Backend
              </label>
              <select
                id="dev-backend"
                value={value.backend}
                onChange={(event) =>
                  patch({ backend: event.target.value as DevOptionsDraft["backend"] })
                }
                className="mt-1 w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-ink"
              >
                <option value="auto">auto</option>
                <option value="local">local</option>
                <option value="llm">llm</option>
                <option value="cross_encoder">cross_encoder</option>
                <option value="jev">jev</option>
              </select>
            </div>

            <div>
              <label htmlFor="dev-embedding" className="block font-medium text-ink-muted">
                Embedding
              </label>
              <select
                id="dev-embedding"
                value={value.embedding}
                onChange={(event) =>
                  patch({ embedding: event.target.value as DevOptionsDraft["embedding"] })
                }
                className="mt-1 w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-ink"
              >
                <option value="lsa">lsa</option>
                <option value="sentence_transformer">sentence_transformer</option>
              </select>
            </div>

            <div>
              <label htmlFor="dev-dataset" className="block font-medium text-ink-muted">
                Dataset
              </label>
              <select
                id="dev-dataset"
                value={value.dataset}
                onChange={(event) =>
                  patch({ dataset: event.target.value as DevOptionsDraft["dataset"] })
                }
                className="mt-1 w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-ink"
              >
                <option value="live">live</option>
                <option value="demo">demo</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={value.verify}
                onChange={(event) => patch({ verify: event.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span className="font-mono" translate="no">
                verify
              </span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={value.deduplicate}
                onChange={(event) => patch({ deduplicate: event.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span className="font-mono" translate="no">
                deduplicate
              </span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={value.history}
                onChange={(event) => patch({ history: event.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span className="font-mono" translate="no">
                history
              </span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={value.routing}
                onChange={(event) => patch({ routing: event.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span className="font-mono" translate="no">
                routing
              </span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={value.multi_agent}
                onChange={(event) => patch({ multi_agent: event.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span className="font-mono" translate="no">
                multi_agent
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="dev-max-rounds" className="block font-medium text-ink-muted">
                max_rounds (0–5)
              </label>
              <input
                id="dev-max-rounds"
                type="number"
                min={0}
                max={5}
                value={value.max_rounds}
                onChange={(event) => patch({ max_rounds: Number(event.target.value) || 0 })}
                className="mt-1 w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs tabular-nums text-ink"
              />
            </div>

            <div>
              <label htmlFor="dev-candidate-k" className="block font-medium text-ink-muted">
                candidate_k (1–50)
              </label>
              <input
                id="dev-candidate-k"
                type="number"
                min={1}
                max={50}
                value={value.candidate_k}
                onChange={(event) => patch({ candidate_k: Number(event.target.value) || 1 })}
                className="mt-1 w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs tabular-nums text-ink"
              />
            </div>

            <div>
              <label htmlFor="dev-as-of" className="block font-medium text-ink-muted">
                as_of (UTC)
              </label>
              <input
                id="dev-as-of"
                type="datetime-local"
                value={value.as_of}
                onChange={(event) => patch({ as_of: event.target.value })}
                className="mt-1 w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-ink"
              />
            </div>
          </div>

          {value.enabled && !value.verify && (
            <p className="rounded border border-warning-border bg-surface px-2.5 py-1.5 text-warning">
              Khi tắt <span className="font-mono">verify</span>, nhận định không được xuất bản và
              chức năng xuất Markdown/JSON sẽ bị vô hiệu hóa.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
