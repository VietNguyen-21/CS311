import { Loader2, Send } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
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
  result: BriefResult | null;
  accessToken?: string | null;
}

const LABEL_VI: Record<AnnotationLabel, string> = {
  correct: "Đúng (correct)",
  incorrect: "Sai (incorrect)",
  unsure: "Chưa chắc (unsure)",
};

export function DevAnnotationsPanel({ result, accessToken }: DevAnnotationsPanelProps) {
  const allClaims: ClaimView[] = result
    ? result.items.flatMap((item) => [...item.claims, ...item.contradicted_claims])
    : [];

  const [selectedClaimId, setSelectedClaimId] = useState(allClaims[0]?.id ?? "");
  const [label, setLabel] = useState<AnnotationLabel>("correct");
  const [note, setNote] = useState("");
  const [annotations, setAnnotations] = useState<AnnotationFeedback[]>([]);
  const [loading, setLoading] = useState(Boolean(result));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const lifecycle = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    if (!result) return;
    const controller = new AbortController();
    lifecycle.current = controller;
    setLoading(true);
    setSaving(false);

    listAnnotations(result.run_id, controller.signal, accessToken)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setAnnotations(rows);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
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
      lifecycle.current = null;
      controller.abort();
    };
  }, [result, accessToken]);

  if (!result) {
    return (
      <section
        className="glass-surface dev-panel"
        data-testid="dev-annotations-panel"
        aria-label="Gán nhãn nhận định nhà phát triển"
      >
        <h3 className="dev-section-title">Gán nhãn kiểm chứng nhận định (/api/dev/annotations)</h3>
        <p className="feed-desc">
          Chưa có lượt chạy nào hoàn tất để gán nhãn. Hãy chọn “Chạy thử nghiệm Pipeline” hoặc
          gửi dữ liệu từ tab “Đầu vào thử nghiệm” trong Dev Studio.
        </p>
      </section>
    );
  }

  const counts = { correct: 0, incorrect: 0, unsure: 0 };
  for (const row of annotations) {
    counts[row.label] += 1;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const signal = lifecycle.current?.signal;
    if (!signal || loading || saving) return;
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
      }, signal, accessToken);
      if (signal.aborted) return;
      const updated = await listAnnotations(result.run_id, signal, accessToken);
      if (signal.aborted) return;
      setAnnotations(updated);
      setNote("");
      setSavedNotice("Đã lưu nhãn đánh giá vào máy chủ.");
    } catch (err: unknown) {
      if (signal.aborted || isAbortError(err)) return;
      setError(
        err instanceof ApiError
          ? formatErrorMessage(err.code, err.message)
          : "Không thể lưu nhãn đánh giá.",
      );
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  };

  return (
    <section
      className="glass-surface dev-panel"
      data-testid="dev-annotations-panel"
      aria-label="Gán nhãn nhận định nhà phát triển"
    >
      <div className="article-meta-row">
        <div>
          <h3 className="dev-section-title">Gán nhãn kiểm chứng nhận định</h3>
          <span className="feed-domain" translate="no">
            run_id: {result.run_id}
          </span>
        </div>
        <div className="source-tag-group">
          <span className="meta-badge verified">Đúng (correct): {counts.correct}</span>
          <span className="meta-badge">Chưa chắc (unsure): {counts.unsure}</span>
          <span className="meta-badge contradicted">Sai (incorrect): {counts.incorrect}</span>
        </div>
      </div>

      {allClaims.length === 0 ? (
        <p className="feed-desc">Lượt chạy này không có nhận định nào để gán nhãn.</p>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="annot-card">
          <div className="dev-form-grid">
            <div className="dev-field">
              <label htmlFor="dev-ann-claim">Nhận định (claim_id)</label>
              <select
                id="dev-ann-claim"
                data-testid="dev-ann-claim-select"
                className="glass-select"
                disabled={saving}
                value={selectedClaimId}
                onChange={(event) => setSelectedClaimId(event.target.value)}
              >
                {allClaims.map((claim) => (
                  <option key={claim.id} value={claim.id}>
                    {claim.id} — {claim.text.slice(0, 76)}
                  </option>
                ))}
              </select>
            </div>

            <div className="dev-field">
              <label htmlFor="dev-ann-label">Nhãn đánh giá</label>
              <select
                id="dev-ann-label"
                data-testid="dev-ann-label-select"
                className="glass-select"
                disabled={saving}
                value={label}
                onChange={(event) => setLabel(event.target.value as AnnotationLabel)}
              >
                <option value="correct">{LABEL_VI.correct}</option>
                <option value="incorrect">{LABEL_VI.incorrect}</option>
                <option value="unsure">{LABEL_VI.unsure}</option>
              </select>
            </div>
          </div>

          <div className="annot-actions">
            {(["correct", "incorrect", "unsure"] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                data-testid={`dev-ann-quick-${choice}`}
                className={`annot-btn${label === choice ? ` sel-${choice}` : ""}`}
                disabled={saving}
                onClick={() => setLabel(choice)}
              >
                {choice}
              </button>
            ))}
            <input
              id="dev-ann-note"
              data-testid="dev-ann-note-input"
              type="text"
              className="glass-input"
              disabled={saving}
              style={{ flex: 1, minWidth: "200px" }}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Ghi chú đánh giá kỹ sư (tùy chọn)..."
              aria-label="Ghi chú đánh giá kỹ sư"
            />
          </div>

          <div className="article-meta-row">
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              data-testid="dev-ann-save-btn"
              disabled={loading || saving}
            >
              {saving ? (
                <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Send size={14} aria-hidden="true" />
              )}
              <span>Lưu nhãn</span>
            </button>

            {savedNotice && (
              <span role="status" aria-live="polite" className="verdict-pill">
                {savedNotice}
              </span>
            )}
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="probe-result err">
          {error}
        </p>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div className="article-meta-row">
          <span className="dev-section-title">Nhãn đã lưu ({annotations.length})</span>
          {loading && <span className="feed-domain">Đang tải…</span>}
        </div>
        {annotations.length > 0 &&
          annotations.map((row) => (
            <div key={row.id} className="toggle-row">
              <div className="wrap-anywhere">
                <span translate="no">{row.claim_id}</span> ·{" "}
                <strong>{LABEL_VI[row.label]}</strong>
                {row.note ? ` — ${row.note}` : ""}
              </div>
              <span className="feed-domain">{formatDateTime(row.created_at)}</span>
            </div>
          ))}
      </div>
    </section>
  );
}
