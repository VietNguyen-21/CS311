import { Loader2, Send, Tag } from "lucide-react";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, createAnnotation, listAnnotations } from "../api/client.ts";
import { isAbortError } from "../api/sse.ts";
import type {
  AnnotationFeedback,
  AnnotationLabel,
  BriefResult,
  ClaimView,
} from "../api/types.ts";
import { formatDateTime, formatErrorMessage } from "../lib/messages.ts";

interface DevAnnotationsPanelProps {
  result: BriefResult;
}

const LABEL_VI: Record<AnnotationLabel, string> = {
  correct: "Đúng (correct)",
  incorrect: "Sai (incorrect)",
  unsure: "Chưa chắc (unsure)",
};

export function DevAnnotationsPanel({ result }: DevAnnotationsPanelProps) {
  const allClaims: ClaimView[] = result.items.flatMap((item) => [
    ...item.claims,
    ...item.contradicted_claims,
  ]);

  const [selectedClaimId, setSelectedClaimId] = useState(allClaims[0]?.id ?? "");
  const [label, setLabel] = useState<AnnotationLabel>("correct");
  const [note, setNote] = useState("");
  const [annotations, setAnnotations] = useState<AnnotationFeedback[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    setSelectedClaimId(allClaims[0]?.id ?? "");
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    listAnnotations(result.run_id, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setAnnotations(rows);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) {
          return;
        }
        setError(
          err instanceof ApiError
            ? formatErrorMessage(err.code, err.message)
            : "Không tải được danh sách nhãn hiện có.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [result.run_id]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedClaimId) {
      setError("Không có nhận định nào để gán nhãn.");
      return;
    }
    setSaving(true);
    setError(null);
    setSavedNotice(null);

    try {
      await createAnnotation({
        run_id: result.run_id,
        claim_id: selectedClaimId,
        label,
        ...(note.trim().length > 0 ? { note: note.trim() } : {}),
      });
      const updated = await listAnnotations(result.run_id);
      setAnnotations(updated);
      setNote("");
      setSavedNotice("Đã lưu nhãn đánh giá.");
    } catch (err: unknown) {
      setError(
        err instanceof ApiError
          ? formatErrorMessage(err.code, err.message)
          : "Không thể lưu nhãn đánh giá.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="dev-annotations-panel"
      aria-label="Gán nhãn nhà phát triển"
      className="rounded-lg border border-warning-border bg-surface p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Tag className="h-4 w-4 text-warning" aria-hidden="true" />
          <h3 className="font-serif text-base font-semibold text-ink">Gán nhãn</h3>
          <span className="rounded border border-warning-border bg-warning-bg px-1.5 py-0.5 font-mono text-[11px] text-warning">
            DEV ONLY
          </span>
        </div>
        <span className="font-mono text-xs text-ink-muted" translate="no">
          {result.run_id}
        </span>
      </div>

      {allClaims.length === 0 ? (
        <p className="mt-3 text-xs text-ink-muted">
          Lượt chạy này không có nhận định nào để gán nhãn.
        </p>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="dev-ann-claim" className="block text-xs font-medium text-ink">
                Nhận định
              </label>
              <select
                id="dev-ann-claim"
                value={selectedClaimId}
                onChange={(event) => setSelectedClaimId(event.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-surface px-2.5 py-2 text-xs text-ink"
              >
                {allClaims.map((claim) => (
                  <option key={claim.id} value={claim.id}>
                    {claim.id} — {claim.text.slice(0, 80)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="dev-ann-label" className="block text-xs font-medium text-ink">
                Nhãn đánh giá
              </label>
              <select
                id="dev-ann-label"
                value={label}
                onChange={(event) => setLabel(event.target.value as AnnotationLabel)}
                className="mt-1 w-full rounded-md border border-border bg-surface px-2.5 py-2 text-xs text-ink"
              >
                <option value="correct">{LABEL_VI.correct}</option>
                <option value="incorrect">{LABEL_VI.incorrect}</option>
                <option value="unsure">{LABEL_VI.unsure}</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="dev-ann-note" className="block text-xs font-medium text-ink">
              Ghi chú (tùy chọn)
            </label>
            <input
              id="dev-ann-note"
              type="text"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Ghi nhận nguyên nhân hoặc câu đối chiếu…"
              className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 text-xs text-ink placeholder:text-ink-placeholder"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-medium text-white transition-colors duration-150 hover:bg-accent-hover disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Lưu nhãn</span>
            </button>

            {savedNotice && (
              <span role="status" aria-live="polite" className="text-xs text-supported">
                {savedNotice}
              </span>
            )}
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-3 text-xs text-contradicted">
          {error}
        </p>
      )}

      <div className="mt-4 border-t border-border pt-3">
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span className="font-medium text-ink">
            Nhãn đã lưu ({annotations.length})
          </span>
          {loading && <span>Đang tải…</span>}
        </div>
        {annotations.length > 0 && (
          <ul className="mt-2 divide-y divide-border rounded-md border border-border bg-bg/50">
            {annotations.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-mono text-ink-muted" translate="no">
                    {row.claim_id}
                  </span>
                  <span className="mx-1.5 text-border">·</span>
                  <span className="font-medium text-ink">{LABEL_VI[row.label]}</span>
                  {row.note && <span className="ml-2 text-ink-muted">— {row.note}</span>}
                </div>
                <span className="font-mono text-[11px] text-ink-muted">
                  {formatDateTime(row.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
