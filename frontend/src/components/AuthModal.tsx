import { CheckCircle2, Loader2, LogOut, Mail, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { AuthUser, MagicLinkOutcome } from "../lib/supabaseAuth.ts";

interface AuthModalProps {
  open: boolean;
  user: AuthUser | null;
  onSendMagicLink: (email: string) => Promise<MagicLinkOutcome>;
  onSignOut: () => Promise<void>;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AuthModal({
  open,
  user,
  onSendMagicLink,
  onSignOut,
  onClose,
  returnFocusRef,
  fallbackFocusRef,
}: AuthModalProps) {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentToEmail, setSentToEmail] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open) {
      setError(null);
      setSubmitting(false);
      setSigningOut(false);
      if (user) {
        setSentToEmail(null);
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
      if (!user) {
        requestAnimationFrame(() => emailInputRef.current?.focus());
      }
    } else if (wasOpenRef.current) {
      setError(null);
      setSentToEmail(null);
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
      const dialog = dialogRef.current;
      if (dialog && dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    };
  }, [open, user, returnFocusRef, fallbackFocusRef]);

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

  useEffect(() => {
    if (open && !user && error) emailInputRef.current?.focus();
  }, [open, user, error]);

  if (!open) {
    return null;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (user || submitting) return;

    const trimmed = email.trim();
    if (!EMAIL_RE.test(trimmed)) {
      setError("Vui lòng nhập địa chỉ email hợp lệ.");
      emailInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setError(null);
    const outcome = await onSendMagicLink(trimmed);
    setSubmitting(false);

    if (outcome.ok) {
      setSentToEmail(trimmed);
      setEmail(trimmed);
    } else {
      setError(outcome.message);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    await onSignOut();
    setSigningOut(false);
    onClose();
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
      aria-labelledby="auth-modal-title"
      data-testid="auth-modal"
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
      <form className="modal modal-card" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <div className="article-meta-row">
          <div>
            <h2 className="source-doc-title" id="auth-modal-title">
              {user ? "Tài khoản VeriBrief" : "Đăng nhập bằng liên kết email"}
            </h2>
            <p className="feed-desc">
              {user
                ? "Hồ sơ quan tâm, nguồn theo dõi và lịch sử phiên đang được đồng bộ với tài khoản của bạn."
                : "Nhập email để nhận liên kết đăng nhập một lần — không cần mật khẩu."}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="auth-close-btn"
            aria-label="Đóng hộp thoại tài khoản"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>

        {user ? (
          <div className="auth-account-panel" data-testid="auth-account-panel">
            <div className="auth-account-card">
              <div className="source-tag-group">
                <span className="meta-badge verified">
                  <ShieldCheck size={13} aria-hidden="true" />
                  <span>Đang đăng nhập</span>
                </span>
              </div>
              <div className="auth-account-email wrap-anywhere" data-testid="auth-user-email">
                {user.email ?? "Tài khoản đã xác thực"}
              </div>
              <p className="feed-desc" style={{ margin: 0 }}>
                Các chỉnh sửa hồ sơ quan tâm, nguồn tin cá nhân và bản tin hoàn tất sẽ được lưu
                riêng theo tài khoản trên máy chủ.
              </p>
            </div>

            <div className="article-meta-row">
              <span className="feed-domain">Phiên đăng nhập tự động làm mới an toàn</span>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                data-testid="auth-signout-btn"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
              >
                {signingOut ? (
                  <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <LogOut size={14} aria-hidden="true" />
                )}
                <span>{signingOut ? "Đang đăng xuất…" : "Đăng xuất"}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="auth-form-stack">
            {sentToEmail ? (
              <div
                className="probe-result ok"
                role="status"
                aria-live="polite"
                data-testid="auth-sent-notice"
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                  <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
                  <div>
                    <strong>Đã gửi liên kết đăng nhập</strong>
                    <p style={{ margin: "4px 0 0" }}>
                      Kiểm tra hộp thư <strong>{sentToEmail}</strong> (kể cả thư mục Spam) và mở
                      liên kết để hoàn tất đăng nhập.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <p className="auth-info-note">
                Đăng nhập giúp lưu hồ sơ quan tâm, nguồn theo dõi cá nhân và lịch sử phiên tổng hợp.
                Bạn vẫn có thể đóng hộp thoại này để dùng VeriBrief ở chế độ ẩn danh.
              </p>
            )}

            <div className="dev-field">
              <label htmlFor="auth-email-input">Địa chỉ email</label>
              <input
                ref={emailInputRef}
                id="auth-email-input"
                name="email"
                type="email"
                className="glass-input"
                data-testid="auth-email-input"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setError(null);
                  setSentToEmail(null);
                }}
                autoComplete="email"
                spellCheck={false}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "auth-email-error" : undefined}
                placeholder="ban@example.com"
                disabled={submitting}
              />
            </div>

            {error && (
              <p id="auth-email-error" role="alert" data-testid="auth-error" className="probe-result err">
                {error}
              </p>
            )}

            <div className="article-meta-row">
              <span className="feed-domain">Chỉ dùng liên kết xác thực qua email</span>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                data-testid="auth-submit-btn"
                disabled={submitting}
              >
                {submitting ? (
                  <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                ) : (
                  <Mail size={14} aria-hidden="true" />
                )}
                <span>
                  {submitting
                    ? "Đang gửi…"
                    : sentToEmail
                      ? "Gửi lại liên kết"
                      : "Gửi liên kết đăng nhập"}
                </span>
              </button>
            </div>
          </div>
        )}
      </form>
    </dialog>
  );
}
