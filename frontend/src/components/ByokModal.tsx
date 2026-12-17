import { Eye, EyeOff, Loader2, PlugZap, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { ApiError, probeByok } from "../api/client.ts";
import { MODEL_ID_RE, modelIdForLabel } from "../lib/llmProviders.ts";
import { isAbortError } from "../api/sse.ts";
import type { ByokConfig } from "../api/types.ts";
import { formatErrorMessage, formatProbeResult } from "../lib/messages.ts";

interface ByokModalProps {
  open: boolean;
  value: ByokConfig;
  onSave: (next: ByokConfig) => void;
  onClear: () => void;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const PRINTABLE_ASCII_RE = /^[\x20-\x7E]{16,512}$/;

function validateByokDraft(draft: ByokConfig, requireKey: boolean): string | null {
  const key = draft.apiKey.trim();
  const baseUrl = draft.baseUrl?.trim() ?? "";
  const model = draft.model?.trim() ?? "";

  if (key.length === 0) {
    if (requireKey) {
      return "Vui lòng nhập X-LLM-Api-Key (16–512 ký tự ASCII in được).";
    }
    if (baseUrl.length > 0 || model.length > 0) {
      return "Vui lòng nhập API Key khi cấu hình Base URL hoặc Model (hoặc chuyển sang AI Máy chủ Miễn phí).";
    }
    return null;
  }

  if (!PRINTABLE_ASCII_RE.test(key)) {
    return "API Key phải gồm 16–512 ký tự ASCII in được (không chứa dấu tiếng Việt hoặc ký tự điều khiển).";
  }

  if (baseUrl.length > 0) {
    try {
      const parsed = new URL(baseUrl);
      const isLocal =
        parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "::1" ||
        parsed.hostname === "[::1]";
      const allowedProtocol =
        parsed.protocol === "https:" || (parsed.protocol === "http:" && isLocal);
      if (!allowedProtocol || parsed.username || parsed.password || parsed.search || parsed.hash) {
        return "Base URL phải dùng HTTPS (hoặc HTTP chỉ cho localhost) và không chứa thông tin đăng nhập, query hay fragment.";
      }
    } catch {
      return "Base URL không phải địa chỉ hợp lệ (ví dụ: https://api.openai.com/v1).";
    }
  }

  if (model.length > 0 && !MODEL_ID_RE.test(model)) {
    return "Tên Model chỉ chứa ký tự chữ, số hoặc . _ : / - (tối đa 100 ký tự).";
  }

  return null;
}

export function ByokModal({
  open,
  value,
  onSave,
  onClear,
  onClose,
  returnFocusRef,
  fallbackFocusRef,
}: ByokModalProps) {
  const [mode, setMode] = useState<"local" | "byok">(
    value.apiKey.trim().length > 0 ? "byok" : "local",
  );
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(value.baseUrl ?? "");
  const [model, setModel] = useState(value.model ?? "");
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeFeedback, setProbeFeedback] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  const [clearedNotice, setClearedNotice] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);
  const bindKeyInput = useCallback((input: HTMLInputElement | null) => {
    keyInputRef.current = input;
    if (!input) return;
    return () => {
      input.value = "";
      keyInputRef.current = null;
    };
  }, []);
  const probeAbortRef = useRef<AbortController | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const keyInput = keyInputRef.current;
    if (open) {
      setProbing(false);
      const hasExistingKey = value.apiKey.trim().length > 0;
      setMode(hasExistingKey ? "byok" : "local");
      setApiKey(value.apiKey);
      setBaseUrl(value.baseUrl ?? "");
      setModel(value.model ?? "");
      setShowKey(false);
      setError(null);
      setProbeFeedback(null);
      setClearedNotice(false);
      if (keyInput) {
        keyInput.value = value.apiKey;
      }
      const dialog = dialogRef.current;
      if (dialog) {
        if (typeof dialog.showModal === "function") {
          if (!dialog.open) {
            dialog.showModal();
          }
        } else {
          dialog.setAttribute("open", "");
        }
      }
    } else if (wasOpenRef.current) {
      setProbing(false);
      setApiKey("");
      setProbeFeedback(null);
      setClearedNotice(false);
      const opener = returnFocusRef.current;
      const canFocusOpener =
        opener !== null && opener.isConnected && !opener.closest("[inert]");
      if (canFocusOpener) opener.focus();
      if (!canFocusOpener || document.activeElement !== opener) {
        fallbackFocusRef?.current?.focus();
      }
    }
    wasOpenRef.current = open;
    return () => {
      probeAbortRef.current?.abort();
      probeAbortRef.current = null;
      if (keyInput) {
        keyInput.value = "";
      }
      const dialog = dialogRef.current;
      if (dialog && dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    };
  }, [open, value.apiKey, value.baseUrl, value.model, returnFocusRef, fallbackFocusRef]);

  // Synchronize live uncontrolled key input when switching into BYOK tab inside open dialog (FE-01).
  useEffect(() => {
    if (open && mode === "byok" && keyInputRef.current && keyInputRef.current.value !== apiKey) {
      keyInputRef.current.value = apiKey;
    }
  }, [open, mode, apiKey]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const readDraft = (): ByokConfig => ({
    apiKey: apiKey.trim(),
    baseUrl: baseUrl.trim() || undefined,
    model: model.trim() || undefined,
  });

  const invalidateProbe = () => {
    probeAbortRef.current?.abort();
    probeAbortRef.current = null;
    setProbing(false);
    setProbeFeedback(null);
  };

  const handleProbe = async () => {
    const draft = readDraft();
    const validationError = validateByokDraft(draft, true);
    if (validationError) {
      setError(validationError);
      setProbeFeedback(null);
      return;
    }

    probeAbortRef.current?.abort();
    const controller = new AbortController();
    probeAbortRef.current = controller;

    setProbing(true);
    setError(null);
    setProbeFeedback(null);

    try {
      const response = await probeByok(draft, controller.signal);
      if (probeAbortRef.current !== controller || controller.signal.aborted) return;
      setProbeFeedback(formatProbeResult(response));
    } catch (err: unknown) {
      if (probeAbortRef.current !== controller || controller.signal.aborted || isAbortError(err)) return;
      const msg =
        err instanceof ApiError
          ? formatErrorMessage(err.code, err.message)
          : "Không thể gửi yêu cầu kiểm tra kết nối tới /api/byok/probe.";
      setProbeFeedback({ ok: false, message: msg });
    } finally {
      if (probeAbortRef.current === controller) {
        probeAbortRef.current = null;
        setProbing(false);
      }
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (mode === "local") {
      if (keyInputRef.current) keyInputRef.current.value = "";
      setApiKey("");
      setError(null);
      onClear();
      onClose();
      return;
    }

    const draft = readDraft();
    const validationError = validateByokDraft(draft, true);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    onSave(draft);
    onClose();
  };

  const handleClear = () => {
    invalidateProbe();
    setApiKey("");
    if (keyInputRef.current) keyInputRef.current.value = "";
    setBaseUrl("");
    setModel("");
    setError(null);
    setClearedNotice(true);
    setMode("local");
    onClear();
  };

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (node) => node.tabIndex !== -1,
    );
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (!active || active === first || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      aria-modal="true"
      aria-labelledby="byok-modal-title"
      data-testid="byok-modal"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const clickedOutside =
          (rect.width === 0 && rect.height === 0) ||
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom;
        if (clickedOutside) {
          onClose();
        }
      }}
      onKeyDown={handleDialogKeyDown}
    >
      <form className="modal modal-card" onSubmit={handleSubmit}>
        <div className="article-meta-row">
          <div>
            <h2 className="source-doc-title" id="byok-modal-title">
              Mô hình AI truy xuất &amp; kiểm chứng
            </h2>
            <p className="feed-desc">
              Chọn dịch vụ AI miễn phí của máy chủ VeriBrief hoặc dùng API Key riêng của bạn.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="byok-close-btn"
            aria-label="Đóng hộp thoại cấu hình AI"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>

        <button
          type="button"
          className={`engine-option${mode === "local" ? " selected" : ""}`}
          data-testid="engine-option-local"
          aria-pressed={mode === "local"}
          onClick={() => {
            if (mode !== "local") invalidateProbe();
            setMode("local");
            setError(null);
          }}
        >
          <span className="engine-radio" aria-hidden="true" />
          <span>
            <strong style={{ display: "block", fontSize: "14px" }}>
              AI Máy chủ (Miễn phí) — Mặc định
            </strong>
            <span className="feed-desc">
              Mô hình truy xuất &amp; kiểm chứng miễn phí do máy chủ VeriBrief cung cấp (BM25 + LSA
              nhẹ, không cần khóa API).
            </span>
          </span>
        </button>

        <button
          type="button"
          className={`engine-option${mode === "byok" ? " selected" : ""}`}
          data-testid="engine-option-byok"
          aria-pressed={mode === "byok"}
          onClick={() => {
            if (mode !== "byok") invalidateProbe();
            setMode("byok");
            setError(null);
            setClearedNotice(false);
          }}
        >
          <span className="engine-radio" aria-hidden="true" />
          <span>
            <strong style={{ display: "block", fontSize: "14px" }}>Dùng Key riêng (BYOK)</strong>
            <span className="feed-desc">
              Kết nối endpoint OpenAI-compatible của bạn qua header X-LLM-Api-Key, X-LLM-Base-URL,
              X-LLM-Model.
            </span>
          </span>
        </button>

        {mode === "byok" && (
          <div className="byok-fields" data-testid="byok-fields">
            <p className="byok-note">
              An toàn tuyệt đối: Khóa API chỉ lưu tạm trong bộ nhớ RAM của phiên trình duyệt hiện
              tại — không bao giờ ghi xuống bộ nhớ trình duyệt, cookie, cơ sở dữ liệu hay nhật ký
              máy chủ.
            </p>

            <div className="dev-field">
              <label htmlFor="byok-base-url">X-LLM-Base-URL (tùy chọn)</label>
              <input
                id="byok-base-url"
                name="byok-base-url"
                data-testid="byok-base-url-input"
                type="url"
                className="glass-input"
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  setError(null);
                  invalidateProbe();
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://api.openai.com/v1"
              />
            </div>

            <div className="dev-field">
              <label htmlFor="byok-model">X-LLM-Model (tùy chọn)</label>
              <input
                id="byok-model"
                name="byok-model"
                data-testid="byok-model-input"
                type="text"
                className="glass-input"
                value={model}
                onChange={(event) => {
                  setModel(event.target.value);
                  setError(null);
                  invalidateProbe();
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder="gpt-4.1-mini"
              />
            </div>

            <div className="dev-field">
              <label htmlFor="byok-api-key">X-LLM-Api-Key (chỉ trong RAM)</label>
              <div className="byok-key-wrap">
                {/* FE-01: Strictly uncontrolled input (no value/defaultValue attribute) */}
                <input
                  ref={bindKeyInput}
                  id="byok-api-key"
                  name="byok-api-key"
                  data-testid="byok-api-key-input"
                  type={showKey ? "text" : "password"}
                  className="glass-input"
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    setError(null);
                    invalidateProbe();
                    setClearedNotice(false);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="sk-..."
                />
                <button
                  type="button"
                  className="byok-eye-btn"
                  data-testid="byok-toggle-visibility"
                  aria-label={showKey ? "Ẩn API Key" : "Hiện API Key"}
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? (
                    <EyeOff size={16} aria-hidden="true" />
                  ) : (
                    <Eye size={16} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="article-meta-row">
              <button
                type="button"
                className="btn btn-sm"
                data-testid="byok-probe-btn"
                disabled={probing}
                onClick={() => void handleProbe()}
              >
                {probing ? (
                  <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <PlugZap size={14} aria-hidden="true" />
                )}
                <span>{probing ? "Đang kiểm tra…" : "Kiểm tra kết nối API"}</span>
              </button>

              <button
                type="button"
                className="btn btn-sm btn-danger"
                data-testid="byok-clear-btn"
                onClick={handleClear}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Xóa khóa</span>
              </button>
            </div>

            {probeFeedback && (
              <p
                role="status"
                aria-live="polite"
                data-testid="byok-probe-status"
                className={`probe-result ${probeFeedback.ok ? "ok" : "err"}`}
              >
                {probeFeedback.message}
              </p>
            )}
          </div>
        )}

        {error && (
          <p role="alert" data-testid="byok-error" className="probe-result err">
            {error}
          </p>
        )}

        {clearedNotice && (
          <p role="status" aria-live="polite" className="probe-result ok">
            Đã xóa khóa API, Base URL và Model khỏi bộ nhớ phiên. Hệ thống đang ở chế độ AI Máy chủ
            (Miễn phí).
          </p>
        )}

        <div className="article-meta-row">
          <span className="feed-domain" data-testid="byok-mode-summary">
            {mode === "byok"
              ? ["Đang chọn: BYOK", modelIdForLabel(model), "Chỉ lưu trong RAM"].filter(Boolean).join(" · ")
              : "Đang chọn: AI Máy chủ (Miễn phí)"}
          </span>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            data-testid="byok-save-btn"
          >
            Áp dụng cấu hình
          </button>
        </div>
      </form>
    </dialog>
  );
}
