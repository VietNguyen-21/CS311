import { Eye, EyeOff, KeyRound, ShieldAlert, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { ByokConfig } from "../api/types.ts";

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

function validateByokDraft(draft: ByokConfig): string | null {
  const key = draft.apiKey.trim();
  const baseUrl = draft.baseUrl?.trim() ?? "";
  const model = draft.model?.trim() ?? "";

  if (key.length === 0) {
    if (baseUrl.length > 0 || model.length > 0) {
      return "Vui lòng nhập API Key khi cấu hình Base URL hoặc Model (hoặc bấm “Xóa khóa” để dùng chế độ Local).";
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

  if (model.length > 0 && !/^[A-Za-z0-9._:/-]{1,100}$/.test(model)) {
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
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(value.baseUrl ?? "");
  const [model, setModel] = useState(value.model ?? "");
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearedNotice, setClearedNotice] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const keyInput = keyInputRef.current;
    if (open) {
      setApiKey(value.apiKey);
      if (keyInput) keyInput.value = value.apiKey;
      setBaseUrl(value.baseUrl ?? "");
      setModel(value.model ?? "");
      setShowKey(false);
      setError(null);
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
      keyInput?.focus();
    } else if (wasOpenRef.current) {
      setApiKey("");
      setClearedNotice(false);
      const opener = returnFocusRef.current;
      const target =
        opener && opener.isConnected ? opener : (fallbackFocusRef?.current ?? null);
      target?.focus();
    }
    wasOpenRef.current = open;
    return () => {
      if (keyInput) keyInput.value = "";
      const dialog = dialogRef.current;
      if (dialog && dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    };
  }, [open, value.apiKey, value.baseUrl, value.model, returnFocusRef, fallbackFocusRef]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const draft: ByokConfig = {
      apiKey: apiKey.trim(),
      baseUrl: baseUrl.trim() || undefined,
      model: model.trim() || undefined,
    };
    const validationError = validateByokDraft(draft);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    onSave(draft);
    onClose();
  };

  const handleClear = () => {
    setApiKey("");
    if (keyInputRef.current) keyInputRef.current.value = "";
    setBaseUrl("");
    setModel("");
    setError(null);
    setClearedNotice(true);
    onClear();
  };

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") {
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => el.tabIndex !== -1,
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
      aria-modal="true"
      aria-labelledby="byok-modal-title"
      data-testid="byok-modal"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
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
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-md border-0 border-l border-border bg-surface p-0 text-ink shadow-lg overscroll-contain backdrop:bg-ink/40 open:flex open:flex-col"
    >
      <div className="flex h-full w-full flex-col">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 id="byok-modal-title" className="font-serif text-lg font-semibold text-ink">
              Cấu hình BYOK
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại cấu hình BYOK"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-muted transition-colors duration-150 hover:bg-bg hover:text-ink sm:h-10 sm:w-10"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-y-auto px-5 py-5">
          <div className="rounded-md border border-border bg-bg px-3.5 py-3 text-xs leading-relaxed text-ink-muted">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <p>
                Khóa API chỉ lưu tạm trong bộ nhớ phiên React của tab hiện tại — không bao giờ lưu
                vào bộ nhớ trình duyệt, cookie hay URL và sẽ tự động xóa khi bạn đóng trang.
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4">
            <div>
              <label htmlFor="byok-api-key" className="block text-sm font-medium text-ink">
                API Key
              </label>
              <div className="relative mt-1.5">
                <input
                  ref={keyInputRef}
                  id="byok-api-key"
                  name="byok-api-key"
                  type={showKey ? "text" : "password"}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    setClearedNotice(false);
                    setError(null);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="sk-…"
                  className="min-h-[44px] w-full rounded-md border border-border bg-surface py-2.5 pr-12 pl-3 font-mono text-sm text-ink placeholder:text-ink-placeholder sm:min-h-[42px] sm:pr-11"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? "Ẩn API Key" : "Hiện API Key"}
                  className="absolute inset-y-0 right-0 inline-flex min-h-[44px] w-11 items-center justify-center text-ink-muted hover:text-ink sm:min-h-0 sm:w-10"
                >
                  {showKey ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
                Dài 16–512 ký tự ASCII in được. Mẹo: với Ollama hoặc LM Studio nội bộ, bạn có thể
                nhập bất kỳ chuỗi giả nào dài từ 16 ký tự trở lên.
              </p>
            </div>

            <div>
              <label htmlFor="byok-base-url" className="block text-sm font-medium text-ink">
                Base URL <span className="font-normal text-ink-muted">(tùy chọn)</span>
              </label>
              <input
                id="byok-base-url"
                name="byok-base-url"
                type="url"
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  setError(null);
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://api.openai.com/v1…"
                className="mt-1.5 w-full rounded-md border border-border bg-surface px-3 py-2.5 font-mono text-sm text-ink placeholder:text-ink-placeholder max-sm:min-h-11"
              />
              <p className="mt-1 text-xs text-ink-muted">
                Để trống để dùng điểm cuối OpenAI mặc định. Gửi qua tiêu đề{" "}
                <span className="font-mono" translate="no">
                  X-LLM-Base-URL
                </span>
                .
              </p>
            </div>

            <div>
              <label htmlFor="byok-model" className="block text-sm font-medium text-ink">
                Model <span className="font-normal text-ink-muted">(tùy chọn)</span>
              </label>
              <input
                id="byok-model"
                name="byok-model"
                type="text"
                value={model}
                onChange={(event) => {
                  setModel(event.target.value);
                  setError(null);
                }}
                autoComplete="off"
                spellCheck={false}
                placeholder="gpt-4o-mini…"
                className="mt-1.5 w-full rounded-md border border-border bg-surface px-3 py-2.5 font-mono text-sm text-ink placeholder:text-ink-placeholder max-sm:min-h-11"
              />
            </div>

            {error && (
              <p
                role="alert"
                className="rounded-md border border-contradicted-border bg-contradicted-bg px-3 py-2 text-xs text-contradicted"
              >
                {error}
              </p>
            )}

            {clearedNotice && (
              <p
                role="status"
                aria-live="polite"
                className="rounded-md border border-supported-border bg-supported-bg px-3 py-2 text-xs text-supported"
              >
                Đã xóa khóa API, Base URL và Model khỏi bộ nhớ phiên. Hệ thống đang ở chế độ Local.
              </p>
            )}
          </div>

          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            <button
              type="button"
              data-testid="byok-clear-btn"
              onClick={handleClear}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-md border border-contradicted-border bg-contradicted-bg px-3 py-2 text-xs font-medium text-contradicted transition-colors duration-150 hover:bg-contradicted-border/40 sm:min-h-[38px]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Xóa khóa</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-border bg-surface px-3.5 py-2 text-sm font-medium text-ink transition-colors duration-150 hover:bg-bg sm:min-h-[38px]"
              >
                Đóng
              </button>
              <button
                type="submit"
                data-testid="byok-save-btn"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-hover sm:min-h-[38px]"
              >
                Áp dụng
              </button>
            </div>
          </div>
        </form>
      </div>
    </dialog>
  );
}
