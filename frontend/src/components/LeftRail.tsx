import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Code2,
  Cpu,
  LogIn,
  PenLine,
  Rss,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { USER_DEFAULT_ENGINE_LABEL } from "../lib/llmProviders.ts";
import type { AuthUser } from "../lib/supabaseAuth.ts";

export type UserNavTab = "brief" | "sources" | "profile";

const RAIL_FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]):not(.rail-collapse-btn), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface LeftRailProps {
  activeNav: UserNavTab;
  isDevOpen: boolean;
  devMode: boolean;
  railCollapsed: boolean;
  inert?: boolean;
  isMobileDrawerOpen?: boolean;
  theme: "light" | "dark";
  themeAnim: "none" | "to-night" | "to-day";
  serverAiUnavailable?: boolean;
  authEnabled?: boolean;
  authLoading?: boolean;
  authUser?: AuthUser | null;
  authTriggerRef?: RefObject<HTMLButtonElement | null>;
  briefCount: number;
  activeFeedCount: number;
  historyCount: number;
  onSelectNav: (nav: UserNavTab) => void;
  onToggleCollapse: (collapsed: boolean) => void;
  onToggleTheme: () => void;
  onOpenAuth?: (trigger?: HTMLElement | null) => void;
  onToggleDevStudio: () => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: UserNavTab;
  label: string;
  testId: string;
}> = [
  { id: "brief", label: "Bản tin hôm nay", testId: "rail-nav-brief" },
  { id: "sources", label: "Kho nguồn & Tin tức", testId: "rail-nav-sources" },
  { id: "profile", label: "Hồ sơ & Lịch sử", testId: "rail-nav-profile" },
];

export function LeftRail({
  activeNav,
  isDevOpen,
  devMode,
  railCollapsed,
  inert = false,
  isMobileDrawerOpen = false,
  theme,
  themeAnim,
  serverAiUnavailable = false,
  authEnabled = false,
  authLoading = false,
  authUser = null,
  authTriggerRef,
  briefCount,
  activeFeedCount,
  historyCount,
  onSelectNav,
  onToggleCollapse,
  onToggleTheme,
  onOpenAuth,
  onToggleDevStudio,
}: LeftRailProps) {
  const railRef = useRef<HTMLElement>(null);
  const navBtnRefs = useRef<Record<UserNavTab, HTMLButtonElement | null>>({
    brief: null,
    sources: null,
    profile: null,
  });
  const initializedRef = useRef(false);
  const [indicator, setIndicator] = useState<{
    y: number;
    h: number;
    immediate: boolean;
  }>({ y: 8, h: 44, immediate: true });

  const syncRailIndicator = useCallback(
    (immediate: boolean) => {
      const btn = navBtnRefs.current[activeNav];
      if (!btn) {
        return;
      }
      setIndicator({
        y: btn.offsetTop,
        h: btn.offsetHeight || 44,
        immediate,
      });
    },
    [activeNav],
  );

  useLayoutEffect(() => {
    const immediate = !initializedRef.current;
    syncRailIndicator(immediate);
    if (immediate) {
      initializedRef.current = true;
    }
  }, [syncRailIndicator]);

  useEffect(() => {
    const handleResize = () => syncRailIndicator(true);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [syncRailIndicator]);

  useEffect(() => {
    if (!isMobileDrawerOpen) return;
    const rail = railRef.current;
    if (!rail) return;
    const target =
      rail.querySelector<HTMLElement>('[aria-current="page"]') ??
      rail.querySelector<HTMLElement>(RAIL_FOCUSABLE_SELECTOR);
    target?.focus();
  }, [isMobileDrawerOpen]);

  const handleRailKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!isMobileDrawerOpen || event.key !== "Tab") return;
    const rail = railRef.current;
    if (!rail) return;
    const focusables = Array.from(rail.querySelectorAll<HTMLElement>(RAIL_FOCUSABLE_SELECTOR)).filter(
      (node) => node.tabIndex !== -1 && getComputedStyle(node).display !== "none",
    );
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (!active || active === first || !rail.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !rail.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const counts: Record<UserNavTab, number> = {
    brief: briefCount,
    sources: activeFeedCount,
    profile: historyCount,
  };

  const renderNavIcon = (id: UserNavTab) => {
    if (id === "brief") return <BookOpen size={19} strokeWidth={1.9} aria-hidden="true" />;
    if (id === "sources") return <Rss size={19} strokeWidth={1.9} aria-hidden="true" />;
    return <PenLine size={19} strokeWidth={1.9} aria-hidden="true" />;
  };

  const scenicAnimClass =
    themeAnim === "to-night"
      ? " anim-to-night"
      : themeAnim === "to-day"
        ? " anim-to-day"
        : "";

  return (
    <aside
      ref={railRef}
      className="left-rail"
      data-testid="left-rail"
      aria-label="Thanh điều hướng chính"
      inert={inert}
      onKeyDown={handleRailKeyDown}
    >
      <div className="rail-header">
        <button
          type="button"
          className="brand-trigger"
          data-testid="rail-brand-trigger"
          aria-label={
            railCollapsed
              ? "VeriBrief — Mở rộng thanh điều hướng"
              : "VeriBrief — Về Bản tin hôm nay"
          }
          onClick={() => {
            if (railCollapsed) {
              onToggleCollapse(false);
            } else {
              onSelectNav("brief");
            }
          }}
        >
          <span className="brand-icon-slot">
            <span className="brand-mark" aria-hidden="true">
              <ShieldCheck size={20} strokeWidth={2.1} />
            </span>
            <span className="brand-expand-chevron" aria-hidden="true">
              <ChevronRight size={18} strokeWidth={2.2} />
            </span>
          </span>
          <span className="brand-meta">
            <span className="brand-name">VeriBrief</span>
            <span className="brand-sub">{isDevOpen ? "Không gian kỹ sư" : "Bản tin xác minh"}</span>
          </span>
          <span className="rail-tooltip">Mở rộng thanh điều hướng</span>
        </button>

        <button
          type="button"
          className="rail-collapse-btn"
          data-testid="rail-collapse-btn"
          aria-label="Thu gọn thanh điều hướng"
          title="Thu gọn thanh điều hướng"
          onClick={() => onToggleCollapse(true)}
        >
          <ChevronLeft size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      <nav className="rail-nav" aria-label="Không gian làm việc">
        <div
          className={`rail-indicator${indicator.immediate ? " no-transition" : ""}`}
          aria-hidden="true"
          style={{
            opacity: isDevOpen ? 0 : 1,
            height: `${indicator.h}px`,
            transform: `translate3d(0, ${indicator.y}px, 0)`,
          }}
        />

        {NAV_ITEMS.map((item) => {
          const isActive = !isDevOpen && activeNav === item.id;
          return (
            <button
              key={item.id}
              ref={(node) => {
                navBtnRefs.current[item.id] = node;
              }}
              type="button"
              className={`rail-item${isActive ? " active" : ""}`}
              data-testid={item.testId}
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                if (railCollapsed) {
                  onToggleCollapse(false);
                }
                onSelectNav(item.id);
              }}
            >
              <span className="rail-icon" aria-hidden="true">
                {renderNavIcon(item.id)}
              </span>
              <span className="rail-label-wrap">
                <span>{item.label}</span>
                <span className="rail-count">{counts[item.id]}</span>
              </span>
              <span className="rail-tooltip">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="rail-footer">
        <div
          className={`rail-status-item${serverAiUnavailable ? " is-unavailable" : ""}`}
          data-testid="rail-ai-status"
          role="status"
          aria-label={
            serverAiUnavailable ? "AI máy chủ chưa được cấu hình" : USER_DEFAULT_ENGINE_LABEL
          }
          title={
            railCollapsed
              ? serverAiUnavailable
                ? "AI máy chủ chưa được cấu hình"
                : USER_DEFAULT_ENGINE_LABEL
              : undefined
          }
        >
          <span className="rail-icon" aria-hidden="true">
            <Cpu size={18} strokeWidth={1.9} />
            <span className={`engine-dot${serverAiUnavailable ? " unavailable" : ""}`} />
          </span>
          <span className="rail-label-wrap">
            <span className="util-meta">
              <span className="util-title">{USER_DEFAULT_ENGINE_LABEL}</span>
              {serverAiUnavailable && (
                <span className="util-sub">Chưa được cấu hình</span>
              )}
            </span>
          </span>
          <span className="rail-tooltip">
            {serverAiUnavailable ? "AI máy chủ chưa được cấu hình" : USER_DEFAULT_ENGINE_LABEL}
          </span>
        </div>

        <button
          type="button"
          className="scenic-row"
          data-testid="theme-switch-btn"
          aria-label="Chuyển đổi giao diện Sáng và Tối"
          aria-pressed={theme === "dark"}
          disabled={isDevOpen}
          onClick={() => {
            if (railCollapsed) {
              onToggleCollapse(false);
            }
            onToggleTheme();
          }}
        >
          <span className="scenic-slot">
            <span className={`scenic-pill${scenicAnimClass}`} aria-hidden="true">
              <span className="sky-layer sky-day" />
              <span className="sky-layer sky-dusk" />
              <span className="sky-layer sky-night" />
              <svg className="scenic-clouds" viewBox="0 0 48 28" fill="none">
                <path
                  d="M22 21.5h15.5a3.5 3.5 0 0 0 .4-6.98 5 5 0 0 0-9.6-1.32A3.6 3.6 0 0 0 22 21.5z"
                  fill="rgba(255,255,255,0.92)"
                />
                <circle cx="15" cy="23" r="3.4" fill="rgba(255,255,255,0.72)" />
              </svg>
              <svg className="scenic-stars" viewBox="0 0 48 28" fill="none">
                <circle className="star-twinkle" cx="10" cy="8" r="1.2" fill="#F8FAFC" />
                <circle cx="17" cy="14" r="0.9" fill="#C7D2FE" />
                <circle className="star-twinkle" cx="12" cy="20" r="1" fill="#E0E7FF" />
                <path
                  className="star-twinkle"
                  d="M23 7l.7 1.8L25.5 9.5l-1.8.7L23 12l-.7-1.8-1.8-.7 1.8-.7L23 7z"
                  fill="#FEF08A"
                />
              </svg>
              <span className="scenic-sun" />
              <svg className="scenic-moon" viewBox="0 0 20 20" fill="none">
                <path
                  d="M15.8 12.6A6.8 6.8 0 0 1 7.4 4.2a6.8 6.8 0 1 0 8.4 8.4z"
                  fill="#F8FAFC"
                />
              </svg>
            </span>
          </span>
          <span className="scenic-label-wrap">
            <span className="util-meta">
              <span className="util-title">
                {theme === "dark" ? "Chế độ Tối" : "Chế độ Sáng"}
              </span>
              <span className="util-sub">
                {theme === "dark" ? "Đêm sao · Chuyển sáng" : "Bình minh · Chuyển tối"}
              </span>
            </span>
          </span>
          <span className="rail-tooltip">
            {theme === "dark" ? "Chuyển sang Chế độ Sáng" : "Chuyển sang Chế độ Tối"}
          </span>
        </button>

        {authEnabled && onOpenAuth && (
          <button
            ref={authTriggerRef}
            type="button"
            className={`rail-util-btn${authUser ? " auth-signed-in" : ""}`}
            data-testid={authUser ? "rail-account-btn" : "rail-auth-btn"}
            aria-label={
              authUser
                ? `Tài khoản đã đăng nhập: ${authUser.email ?? "Người dùng"}`
                : "Đăng nhập bằng liên kết email"
            }
            disabled={authLoading}
            onClick={(event) => onOpenAuth(event.currentTarget)}
          >
            <span className="rail-icon" aria-hidden="true">
              {authUser ? (
                <>
                  <UserCheck size={18} strokeWidth={1.9} />
                  <span className="engine-dot" />
                </>
              ) : (
                <LogIn size={18} strokeWidth={1.9} />
              )}
            </span>
            <span className="rail-label-wrap">
              <span className="util-meta">
                <span className="util-title">
                  {authLoading
                    ? "Đang kiểm tra…"
                    : authUser
                      ? authUser.email ?? "Tài khoản của tôi"
                      : "Đăng nhập"}
                </span>
                <span className="util-sub">
                  {authUser ? "Đã đồng bộ · Tài khoản" : "Lưu hồ sơ & lịch sử"}
                </span>
              </span>
            </span>
            <span className="rail-tooltip">
              {authUser
                ? `Tài khoản: ${authUser.email ?? "Đã đăng nhập"}`
                : "Đăng nhập bằng email"}
            </span>
          </button>
        )}

        {devMode && (
          <button
            type="button"
            className={`rail-util-btn${isDevOpen ? " dev-active" : ""}`}
            data-testid="dev-studio-btn"
            aria-label="Mở Dev Studio dành riêng cho kỹ sư"
            aria-pressed={isDevOpen}
            onClick={() => {
              if (railCollapsed) {
                onToggleCollapse(false);
              }
              onToggleDevStudio();
            }}
          >
            <span className="rail-icon" aria-hidden="true">
              <Code2 size={18} strokeWidth={1.9} />
            </span>
            <span className="rail-label-wrap">
              <span className="util-meta">
                <span className="util-title">Dev Studio</span>
                <span className="util-sub">ADLC &amp; Thử nghiệm</span>
              </span>
            </span>
            <span className="rail-tooltip">Dev Studio (Kỹ sư)</span>
          </button>
        )}
      </div>
    </aside>
  );
}
