import {
  ChevronRight,
  Code2,
  Compass,
  Cpu,
  History,
  LogIn,
  Monitor,
  Moon,
  PanelLeftClose,
  Rss,
  Search,
  ShieldCheck,
  Sun,
  UserCheck,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { USER_DEFAULT_ENGINE_LABEL } from "../lib/llmProviders.ts";
import type { AuthUser } from "../lib/supabaseAuth.ts";
import type { ResolvedTheme, ThemePreference } from "../lib/theme.ts";

export type UserNavTab = "discover" | "sources" | "profile";

const RAIL_FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]):not(.rail-collapse-btn), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface LeftRailProps {
  activeNav: UserNavTab;
  isDevOpen: boolean;
  devMode: boolean;
  railCollapsed: boolean;
  searchOpen: boolean;
  inert?: boolean;
  isMobileDrawerOpen?: boolean;
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  serverAiUnavailable?: boolean;
  authEnabled?: boolean;
  authLoading?: boolean;
  authUser?: AuthUser | null;
  authTriggerRef?: RefObject<HTMLButtonElement | null>;
  searchTriggerRef?: RefObject<HTMLButtonElement | null>;
  activeFeedCount: number;
  historyCount: number;
  onSelectNav: (nav: UserNavTab) => void;
  onToggleSearch: (trigger?: HTMLElement | null) => void;
  onToggleCollapse: (collapsed: boolean) => void;
  onSelectThemePreference: (pref: ThemePreference) => void;
  onOpenAuth?: (trigger?: HTMLElement | null) => void;
  onToggleDevStudio: () => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: UserNavTab;
  label: string;
  testId: string;
}> = [
  { id: "discover", label: "Khám phá", testId: "rail-nav-discover" },
  { id: "sources", label: "Kho nguồn", testId: "rail-nav-sources" },
  { id: "profile", label: "Hồ sơ & Lịch sử", testId: "rail-nav-profile" },
];

export function LeftRail({
  activeNav,
  isDevOpen,
  devMode,
  railCollapsed,
  searchOpen,
  inert = false,
  isMobileDrawerOpen = false,
  themePreference,
  resolvedTheme,
  serverAiUnavailable = false,
  authEnabled = false,
  authLoading = false,
  authUser = null,
  authTriggerRef,
  searchTriggerRef,
  activeFeedCount,
  historyCount,
  onSelectNav,
  onToggleSearch,
  onToggleCollapse,
  onSelectThemePreference,
  onOpenAuth,
  onToggleDevStudio,
}: LeftRailProps) {
  const railRef = useRef<HTMLElement>(null);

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
    const focusables = Array.from(
      rail.querySelectorAll<HTMLElement>(RAIL_FOCUSABLE_SELECTOR),
    ).filter((node) => node.tabIndex !== -1 && getComputedStyle(node).display !== "none");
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

  const renderNavIcon = (id: UserNavTab) => {
    if (id === "discover") return <Compass size={19} strokeWidth={1.9} aria-hidden="true" />;
    if (id === "sources") return <Rss size={19} strokeWidth={1.9} aria-hidden="true" />;
    return <History size={19} strokeWidth={1.9} aria-hidden="true" />;
  };

  const counts: Partial<Record<UserNavTab, number>> = {
    sources: activeFeedCount,
    profile: historyCount,
  };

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
              : "VeriBrief — Về trang Khám phá"
          }
          onClick={() => {
            if (railCollapsed) {
              onToggleCollapse(false);
            } else {
              onSelectNav("discover");
            }
          }}
        >
          <span className="brand-icon-slot">
            <span className="brand-mark" aria-hidden="true">
              <ShieldCheck size={18} strokeWidth={2.1} />
            </span>
            <span className="brand-expand-chevron" aria-hidden="true">
              <ChevronRight size={16} strokeWidth={2.2} />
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
          <PanelLeftClose size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      {/* Collapsible / Hidable Search & Retrieve Entry */}
      {!isDevOpen && (
        <div className="rail-search-wrap">
          <button
            ref={searchTriggerRef}
            type="button"
            className={`rail-search-trigger${searchOpen ? " active" : ""}`}
            data-testid="rail-search-trigger"
            aria-label="Mở Tìm kiếm và Truy xuất"
            aria-expanded={searchOpen}
            onClick={(event) => onToggleSearch(event.currentTarget)}
          >
            <span className="rail-icon" aria-hidden="true">
              <Search size={18} strokeWidth={1.9} />
            </span>
            <span className="rail-label-wrap">
              <span>Tìm kiếm &amp; Truy xuất</span>
              <kbd className="rail-kbd" translate="no">
                Ctrl K
              </kbd>
            </span>
            <span className="rail-tooltip">Tìm kiếm &amp; Truy xuất (Ctrl+K)</span>
          </button>
        </div>
      )}

      <nav className="rail-nav" aria-label="Điều hướng chính">
        {NAV_ITEMS.map((item) => {
          const isActive = !isDevOpen && activeNav === item.id;
          const badgeCount = counts[item.id];
          return (
            <button
              key={item.id}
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
                {badgeCount !== undefined && <span className="rail-count">{badgeCount}</span>}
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
              {serverAiUnavailable && <span className="util-sub">Chưa được cấu hình</span>}
            </span>
          </span>
          <span className="rail-tooltip">
            {serverAiUnavailable ? "AI máy chủ chưa được cấu hình" : USER_DEFAULT_ENGINE_LABEL}
          </span>
        </div>

        {/* 3-State Editorial Theme Switcher */}
        <div
          className="theme-switcher"
          role="group"
          aria-label="Chọn giao diện màu sắc"
          data-testid="theme-switcher"
        >
          <button
            type="button"
            className={`theme-seg-btn${themePreference === "light" ? " active" : ""}`}
            data-testid="theme-btn-light"
            aria-pressed={themePreference === "light"}
            aria-label="Giao diện Sáng"
            disabled={isDevOpen}
            onClick={() => onSelectThemePreference("light")}
          >
            <Sun size={14} aria-hidden="true" />
            <span>Sáng</span>
          </button>
          <button
            type="button"
            className={`theme-seg-btn${themePreference === "dark" ? " active" : ""}`}
            data-testid="theme-btn-dark"
            aria-pressed={themePreference === "dark"}
            aria-label="Giao diện Tối"
            disabled={isDevOpen}
            onClick={() => onSelectThemePreference("dark")}
          >
            <Moon size={14} aria-hidden="true" />
            <span>Tối</span>
          </button>
          <button
            type="button"
            className={`theme-seg-btn${themePreference === "system" ? " active" : ""}`}
            data-testid="theme-btn-system"
            aria-pressed={themePreference === "system"}
            aria-label="Giao diện Theo hệ thống"
            title="Theo hệ thống"
            disabled={isDevOpen}
            onClick={() => onSelectThemePreference("system")}
          >
            <Monitor size={14} aria-hidden="true" />
            <span>Hệ thống</span>
          </button>
        </div>

        {/* Collapsed rail icon fallback for theme */}
        <button
          type="button"
          className="rail-util-btn theme-collapsed-btn"
          data-testid="theme-collapsed-btn"
          aria-label="Mở rộng để đổi giao diện Sáng / Tối / Theo hệ thống"
          disabled={isDevOpen}
          onClick={() => onToggleCollapse(false)}
        >
          <span className="rail-icon" aria-hidden="true">
            {resolvedTheme === "dark" ? (
              <Moon size={18} strokeWidth={1.9} />
            ) : (
              <Sun size={18} strokeWidth={1.9} />
            )}
          </span>
          <span className="rail-tooltip">
            Giao diện: {themePreference === "system" ? "Theo hệ thống" : themePreference === "dark" ? "Tối" : "Sáng"}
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
