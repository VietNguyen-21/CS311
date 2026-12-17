import { AlertCircle, AlertTriangle, Ban, Menu, Square, Zap } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, getHealth } from "./api/client.ts";
import { isAbortError } from "./api/sse.ts";
import type { ByokConfig, Health, OutputLanguage } from "./api/types.ts";
import { AuthModal } from "./components/AuthModal.tsx";
import { ByokModal } from "./components/ByokModal.tsx";
import { DevStudio } from "./components/DevStudio.tsx";
import { FirstLoadEmptyState, ZeroItemsState } from "./components/EmptyState.tsx";
import { FilterBar } from "./components/FilterBar.tsx";
import { LeftRail } from "./components/LeftRail.tsx";
import type { UserNavTab } from "./components/LeftRail.tsx";
import { PipelineStepper } from "./components/PipelineStepper.tsx";
import { ProfileHistoryView } from "./components/ProfileHistoryView.tsx";
import { SourcesView } from "./components/SourcesView.tsx";
import { SplitWorkbench } from "./components/SplitWorkbench.tsx";
import {
  SERVER_AI_UNAVAILABLE_MESSAGE,
  USER_DEFAULT_ENGINE_LABEL,
  isServerAiAvailable,
  resolveStudioRun,
} from "./lib/llmProviders.ts";
import { formatErrorMessage, MISSING_SOURCES_MESSAGE, sourceOverflowMessage } from "./lib/messages.ts";
import { createInitialProfiles, createInitialSources } from "./lib/presets.ts";
import type { FollowedSource, SessionRunRecord, UserProfile } from "./lib/presets.ts";
import { useSupabaseAuth } from "./lib/supabaseAuth.ts";
import type { SupabaseAuthState } from "./lib/supabaseAuth.ts";
import { useAccountSync } from "./lib/useAccountSync.ts";
import { useRunSession } from "./lib/useRunSession.ts";
import {
  DEFAULT_TOP_K,
  INITIAL_DEV_OPTIONS,
  MAX_WEB_SOURCES,
  buildBriefRequest,
} from "./lib/requestBuilder.ts";
import type { DevOptionsDraft, SubmitBriefPayload } from "./lib/requestBuilder.ts";

type HealthState =
  | { kind: "loading" }
  | { kind: "ready"; health: Health }
  | { kind: "error"; message: string };

interface ToastItem {
  id: number;
  message: string;
  workspace?: SessionRunRecord["source"];
}

const NAV_HEADERS: Record<UserNavTab, { eyebrow: string; title: string }> = {
  brief: {
    eyebrow: "Bản tin xác minh theo hồ sơ · Đối chiếu từng câu nguồn",
    title: "Bản tin công nghệ hôm nay",
  },
  sources: {
    eyebrow: "Thu thập nguồn công khai an toàn · Tuân thủ robots.txt",
    title: "Kho nguồn & Tin tức theo dõi",
  },
  profile: {
    eyebrow: "Cá nhân hóa chủ đề quan tâm & Lưu tạm phiên đọc trong RAM",
    title: "Hồ sơ quan tâm & Lịch sử phiên",
  },
};

export function App() {
  const [healthState, setHealthState] = useState<HealthState>({ kind: "loading" });
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [activeNav, setActiveNav] = useState<UserNavTab>("brief");
  const health = healthState.kind === "ready" ? healthState.health : null;
  const auth = useSupabaseAuth(health?.auth?.enabled !== false);

  useEffect(() => {
    const controller = new AbortController();
    getHealth(controller.signal)
      .then((health) => {
        if (!controller.signal.aborted) setHealthState({ kind: "ready", health });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        const message = error instanceof ApiError
          ? formatErrorMessage(error.code, error.message)
          : "Không thể kết nối tới máy chủ kiểm chứng (/api/health).";
        setHealthState({ kind: "error", message });
      });
    return () => controller.abort();
  }, []);

  return <AccountWorkspace key={auth.identityGeneration}
    {...{ auth, healthState, theme, setTheme, activeNav, setActiveNav }} />;
}

function AccountWorkspace({
  auth, healthState, theme, setTheme, activeNav, setActiveNav,
}: {
  auth: SupabaseAuthState;
  healthState: HealthState;
  theme: "light" | "dark";
  setTheme: (theme: "light" | "dark") => void;
  activeNav: UserNavTab;
  setActiveNav: (tab: UserNavTab) => void;
}) {
  const [themeAnim, setThemeAnim] = useState<"none" | "to-night" | "to-day">("none");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 900px)").matches
      : false,
  );
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [isDevOpen, setIsDevOpen] = useState(false);

  const [profiles, setProfiles] = useState<UserProfile[]>(createInitialProfiles);
  const [activeProfileId, setActiveProfileId] = useState<string>("ai-rag");
  const [days, setDays] = useState<number>(7);
  const [language, setLanguage] = useState<OutputLanguage>("vi");
  const [sources, setSources] = useState<FollowedSource[]>(createInitialSources);
  const sourcesRef = useRef(sources);
  const sourceWrites = useRef(new Map<string, boolean>());
  const [pendingSources, setPendingSources] = useState<ReadonlySet<string>>(() => new Set());
  const updateSources = useCallback((update: (current: FollowedSource[]) => FollowedSource[]) => {
    sourcesRef.current = update(sourcesRef.current);
    setSources(sourcesRef.current);
  }, []);

  const [byok, setByok] = useState<ByokConfig>({ apiKey: "" });
  const [byokModalOpen, setByokModalOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [devOptions, setDevOptions] = useState<DevOptionsDraft>(INITIAL_DEV_OPTIONS);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const devByokTriggerRef = useRef<HTMLButtonElement>(null);
  const byokOpenerRef = useRef<HTMLElement | null>(null);
  const railAuthTriggerRef = useRef<HTMLButtonElement>(null);
  const authOpenerRef = useRef<HTMLElement | null>(null);
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null);
  const restoreMobileFocusRef = useRef(false);
  const themeAnimTimerRef = useRef<number | null>(null);

  const health = healthState.kind === "ready" ? healthState.health : null;
  const devMode = health?.dev_mode === true;
  const serverAiUnavailable = health !== null && !isServerAiAvailable(health);
  const isSignedIn = auth.status === "signed_in" && auth.user !== null;
  const accountId = isSignedIn ? auth.user?.id ?? null : null;
  const accountActive = useRef(false);
  useLayoutEffect(() => {
    accountActive.current = true;
    return () => { accountActive.current = false; };
  }, []);

  const workspace = isDevOpen && devMode ? "dev" : "user";
  const workspaceRef = useRef(workspace);
  const restoreRequest = useRef<AbortController | null>(null);
  const quickRun = resolveStudioRun("quick", devOptions, health?.llm, byok);
  const inputRun = resolveStudioRun("input", devOptions, health?.llm, byok);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0],
    [profiles, activeProfileId],
  );

  const activeSources = useMemo(
    () => sources.filter((s) => s.active),
    [sources],
  );

  useLayoutEffect(() => {
    workspaceRef.current = workspace;
    setToasts((prev) => prev.filter((item) => !item.workspace || item.workspace === workspace));
    return () => {
      restoreRequest.current?.abort();
      restoreRequest.current = null;
    };
  }, [workspace]);

  const notify = useCallback((message: string, scope?: ToastItem["workspace"]) => {
    if (scope && scope !== workspaceRef.current) return;
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, message, workspace: scope }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3400);
  }, []);

  const notifyUser = useCallback((message: string) => notify(message, "user"), [notify]);
  const notifyDev = useCallback((message: string) => notify(message, "dev"), [notify]);

  const handleProfilesHydrated = useCallback((hydrated: UserProfile[]) => {
    setProfiles(hydrated);
    setActiveProfileId((current) =>
      hydrated.some((item) => item.id === current) ? current : (hydrated[0]?.id ?? "ai-rag"),
    );
  }, []);

  const handleSourcesHydrated = useCallback((hydrated: FollowedSource[]) => {
    updateSources(() => hydrated);
  }, [updateSources]);

  const handleSourceServerIdLinked = useCallback(
    (localId: string, saved: { id: string; retention_hours: number | null; enabled: boolean }) => {
      updateSources((prev) =>
        prev.map((item) =>
          item.id === localId
            ? {
                ...item,
                serverId: saved.id,
                retentionHours: saved.retention_hours,
                active: saved.enabled,
              }
            : item,
        ),
      );
    },
    [updateSources],
  );

  const getAccountToken = useCallback(
    () => accountId ? auth.getAccessToken(accountId) : Promise.resolve(null),
    [auth.getAccessToken, accountId],
  );

  const accountSync = useAccountSync({
    signedIn: isSignedIn,
    userId: accountId,
    getAccessToken: getAccountToken,
    onProfilesHydrated: handleProfilesHydrated,
    onSourcesHydrated: handleSourcesHydrated,
    onSourceServerIdLinked: handleSourceServerIdLinked,
    onNotify: notifyUser,
  });

  const accessTokenRef = useRef<string | null>(auth.accessToken);
  accessTokenRef.current = auth.accessToken;
  const getCurrentAccessToken = useCallback(() => accessTokenRef.current, []);

  const userSession = useRunSession("user", notifyUser, {
    accountId,
    getAccessToken: getCurrentAccessToken,
    onRunCompleted: () => {
      if (isSignedIn) {
        accountSync.refreshRuns();
      }
    },
  });
  const devSession = useRunSession("dev", notifyDev, {
    accountId,
    getAccessToken: getCurrentAccessToken,
  });
  const { runState, result: displayedResult, sessionHistory, handleCancelRun } = userSession;
  const isRunning = runState.phase === "running";

  // Sync html[data-theme] and html[data-mode] cleanly
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = isDevOpen ? "#0A0B10" : theme === "dark" ? "#0E0E16" : "#F1F0F7";
    }
  }, [theme, isDevOpen]);

  useEffect(() => {
    document.documentElement.setAttribute("data-mode", isDevOpen && devMode ? "dev" : "user");
  }, [isDevOpen, devMode]);

  // If health reports dev_mode=false, force-exit Dev Studio
  useEffect(() => {
    if (!devMode && isDevOpen) {
      setIsDevOpen(false);
    }
  }, [devMode, isDevOpen]);

  // Close BYOK modal if leaving Dev Studio
  useEffect(() => {
    if ((!devMode || !isDevOpen) && byokModalOpen) {
      setByokModalOpen(false);
    }
  }, [devMode, isDevOpen, byokModalOpen]);

  useEffect(() => {
    if (!auth.enabled && authModalOpen) {
      setAuthModalOpen(false);
    }
  }, [auth.enabled, authModalOpen]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 900px)");
    const sync = () => {
      setIsMobileViewport(media.matches);
      if (!media.matches) {
        restoreMobileFocusRef.current = false;
        setMobileRailOpen(false);
      }
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const closeMobileRail = useCallback((restoreFocus = true) => {
    restoreMobileFocusRef.current = restoreFocus;
    setMobileRailOpen(false);
  }, []);

  useEffect(() => {
    if (!mobileRailOpen && restoreMobileFocusRef.current) {
      restoreMobileFocusRef.current = false;
      if (isMobileViewport && !byokModalOpen && !authModalOpen) {
        mobileMenuBtnRef.current?.focus();
      }
    }
  }, [mobileRailOpen, isMobileViewport, byokModalOpen, authModalOpen]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && mobileRailOpen) {
        closeMobileRail(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileRailOpen, closeMobileRail]);

  useEffect(() => {
    return () => {
      if (themeAnimTimerRef.current !== null) {
        window.clearTimeout(themeAnimTimerRef.current);
      }
    };
  }, []);

  const handleOpenByok = useCallback(
    (trigger?: HTMLElement | null) => {
      if (!devMode || !isDevOpen) return;
      const rawTrigger =
        trigger ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null) ??
        devByokTriggerRef.current;
      byokOpenerRef.current = rawTrigger;
      restoreMobileFocusRef.current = false;
      setByokModalOpen(true);
      setMobileRailOpen(false);
    },
    [devMode, isDevOpen],
  );

  const handleOpenAuth = useCallback(
    (trigger?: HTMLElement | null) => {
      if (!auth.enabled) return;
      const rawTrigger =
        trigger ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null) ??
        railAuthTriggerRef.current;
      authOpenerRef.current = rawTrigger;
      restoreMobileFocusRef.current = false;
      setAuthModalOpen(true);
      setMobileRailOpen(false);
    },
    [auth.enabled],
  );

  const handleToggleTheme = () => {
    if (isDevOpen) return;
    const next = theme === "light" ? "dark" : "light";
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!reduced) {
      setThemeAnim(next === "dark" ? "to-night" : "to-day");
      if (themeAnimTimerRef.current !== null) {
        window.clearTimeout(themeAnimTimerRef.current);
      }
      themeAnimTimerRef.current = window.setTimeout(() => {
        setThemeAnim("none");
      }, 500);
    } else {
      setThemeAnim("none");
    }
    setTheme(next);
  };

  const handleUpdateProfile = (
    profileId: string,
    updater: (prev: UserProfile) => UserProfile,
  ) => {
    const existing = profiles.find((p) => p.id === profileId);
    const updated = existing ? updater(existing) : null;
    setProfiles((prev) => prev.map((p) => (p.id === profileId ? updater(p) : p)));
    if (isSignedIn && updated && updated !== existing) {
      void accountSync.syncProfile(updated);
    }
  };

  const hasFreeSourceSlot = () => {
    const activeCount = sourcesRef.current.filter((source) => source.active).length;
    const reservedCount = [...sourceWrites.current.values()].filter(Boolean).length;
    return activeCount + reservedCount < MAX_WEB_SOURCES;
  };

  const changeSource = async (id: string, activation: boolean, save: () => Promise<boolean>) => {
    sourceWrites.current.set(id, activation);
    setPendingSources(new Set(sourceWrites.current.keys()));
    try {
      return await save() && accountActive.current;
    } finally {
      sourceWrites.current.delete(id);
      if (accountActive.current) {
        setPendingSources(new Set(sourceWrites.current.keys()));
      }
    }
  };

  const toggleSource = async (id: string) => {
    const target = sourcesRef.current.find((source) => source.id === id);
    if (!target || sourceWrites.current.has(id)) return;
    const enabled = !target.active;
    if (enabled && !hasFreeSourceSlot()) {
      notifyUser(`Chỉ có thể bật tối đa ${MAX_WEB_SOURCES} nguồn tin. Hãy tắt bớt nguồn hoặc chờ nguồn đang lưu.`);
      return;
    }
    if (isSignedIn) {
      await changeSource(id, enabled, () => accountSync.syncSourceUpsert(target, enabled));
      return;
    }
    updateSources((current) => current.map((source) => source.id === id ? { ...source, active: enabled } : source));
  };

  const addCustomSource = async (draft: Omit<FollowedSource, "active">) => {
    const enabled = hasFreeSourceSlot();
    const source = { ...draft, active: enabled && !isSignedIn };
    updateSources((current) => [source, ...current]);
    if (isSignedIn && !await changeSource(source.id, enabled, () => accountSync.syncSourceUpsert(source, enabled))) {
      if (accountActive.current) updateSources((current) => current.filter((item) => item.id !== source.id));
      return;
    }
    notifyUser(enabled
      ? `Đã thêm nguồn “${source.name}” vào danh sách theo dõi.`
      : `Đã thêm nguồn “${source.name}” ở trạng thái tắt. Bạn có thể bật khi còn chỗ.`);
  };

  const removeCustomSource = async (id: string) => {
    const target = sourcesRef.current.find((source) => source.id === id);
    if (!target || sourceWrites.current.has(id)) return;
    if (isSignedIn && !await changeSource(id, false, () => accountSync.syncSourceDelete(target))) return;
    updateSources((current) => current.filter((source) => source.id !== id));
    notifyUser("Đã xóa nguồn tin tùy chỉnh.");
  };

  const handleSynthesizeUserBrief = (includeDevOverrides = false) => {
    if (!includeDevOverrides && serverAiUnavailable) {
      return;
    }
    if (!includeDevOverrides) restoreRequest.current?.abort();

    const session = includeDevOverrides ? devSession : userSession;
    const studioRun = includeDevOverrides && devMode ? quickRun : undefined;
    if (activeSources.length > MAX_WEB_SOURCES) {
      (includeDevOverrides ? notifyDev : notifyUser)(sourceOverflowMessage(MAX_WEB_SOURCES));
    }
    const built = buildBriefRequest({
      source: {
        tab: "sources",
        sources: activeSources.slice(0, MAX_WEB_SOURCES).map((s) => ({
          kind: s.kind,
          locator: s.locator,
          name: s.name,
        })),
      },
      profileName: activeProfile.name,
      interests: activeProfile.interests,
      excluded: activeProfile.excludes,
      description: activeProfile.desc,
      profileFilters: activeProfile.filters,
      contentKinds: [],
      languagesText: "",
      topK: DEFAULT_TOP_K,
      days,
      outputLanguage: language,
      devOptions: studioRun?.options,
    });

    if (!includeDevOverrides && activeNav !== "brief") {
      setActiveNav("brief");
    }

    if ("error" in built) {
      session.reportInvalidRequest(built.error);
      return;
    }

    void session.executeStream(built, {
      profileId: activeProfile.id,
      profileName: activeProfile.name,
      days,
      language,
      engineLabel: studioRun?.engineLabel ?? USER_DEFAULT_ENGINE_LABEL,
    }, studioRun?.byok);
  };

  const handleRunDevInputs = (payload: SubmitBriefPayload) => {
    void devSession.executeStream(payload, {
      profileId: activeProfile.id,
      profileName: "Dev Input Run",
      days: payload.request.options?.days ?? 7,
      language: payload.request.options?.language ?? "vi",
      engineLabel: inputRun.engineLabel,
    }, inputRun.byok);
  };

  const handleRestoreHistoryRun = (record: SessionRunRecord) => {
    restoreRequest.current?.abort();
    userSession.restoreRun(record);
    setIsDevOpen(false);
    setActiveNav("brief");
  };

  const handleRestoreServerRun = async (runId: string) => {
    restoreRequest.current?.abort();
    const controller = new AbortController();
    restoreRequest.current = controller;
    try {
      const detail = await accountSync.openServerRun(runId, controller.signal);
      if (!detail || controller.signal.aborted || !accountActive.current) return;
      userSession.restoreBriefResult(detail, USER_DEFAULT_ENGINE_LABEL);
      setActiveNav("brief");
    } finally {
      if (restoreRequest.current === controller) restoreRequest.current = null;
    }
  };

  const headerCopy =
    isDevOpen && devMode
      ? {
          eyebrow: "BẢNG ĐIỀU KHIỂN KỸ SƯ · VERIBRIEF_DEV_MODE=true",
          title: "Dev Studio & Đánh giá ADLC",
        }
      : activeNav === "profile" && isSignedIn
        ? {
            eyebrow: "Cá nhân hóa chủ đề quan tâm & Lịch sử bản tin đồng bộ theo tài khoản",
            title: "Hồ sơ quan tâm & Lịch sử phiên",
          }
        : NAV_HEADERS[activeNav];

  return (
    <>
      <a href="#main-workbench" className="skip-link">
        Chuyển đến nội dung chính
      </a>

      {/* 60 FPS Ambient Background: Static Dots + 2 Pre-feathered Orbs (ZERO filter: blur) */}
      <div className="ambient-bg" aria-hidden="true">
        <div className="ambient-dots" />
        <div className="ambient-orb orb-1" />
        <div className="ambient-orb orb-2" />
      </div>

      <div
        className={`app-shell${railCollapsed ? " rail-collapsed" : ""}${mobileRailOpen ? " mobile-rail-open" : ""}`}
        data-testid="app-shell"
        inert={authModalOpen || (isDevOpen && devMode && byokModalOpen)}
      >
        <div
          className={`mobile-backdrop${mobileRailOpen ? " open" : ""}`}
          data-testid="mobile-backdrop"
          aria-hidden="true"
          onClick={() => closeMobileRail(true)}
        />

        <LeftRail
          activeNav={activeNav}
          isDevOpen={isDevOpen && devMode}
          devMode={devMode}
          railCollapsed={railCollapsed}
          inert={isMobileViewport && !mobileRailOpen}
          isMobileDrawerOpen={isMobileViewport && mobileRailOpen}
          theme={theme}
          themeAnim={themeAnim}
          serverAiUnavailable={serverAiUnavailable}
          authEnabled={auth.enabled}
          authLoading={auth.status === "loading"}
          authUser={auth.user}
          authTriggerRef={railAuthTriggerRef}
          briefCount={displayedResult?.items.length ?? 0}
          activeFeedCount={activeSources.length}
          historyCount={isSignedIn ? accountSync.serverRuns.length : sessionHistory.length}
          onSelectNav={(nav) => {
            setIsDevOpen(false);
            setActiveNav(nav);
            closeMobileRail(isMobileViewport && mobileRailOpen);
          }}
          onToggleCollapse={setRailCollapsed}
          onToggleTheme={handleToggleTheme}
          onOpenAuth={handleOpenAuth}
          onToggleDevStudio={() => {
            if (!devMode) return;
            setIsDevOpen((prev) => !prev);
            closeMobileRail(isMobileViewport && mobileRailOpen);
          }}
        />

        <div className="main-column" inert={isMobileViewport && mobileRailOpen}>
          <div className="content-frame">
            <header className="topbar">
              <div className="topbar-left">
                <button
                  ref={mobileMenuBtnRef}
                  type="button"
                  className="mobile-menu-btn"
                  data-testid="mobile-menu-btn"
                  aria-label="Mở thanh điều hướng"
                  aria-expanded={mobileRailOpen}
                  onClick={() => {
                    if (mobileRailOpen) {
                      closeMobileRail(true);
                    } else {
                      setMobileRailOpen(true);
                    }
                  }}
                >
                  <Menu size={20} aria-hidden="true" />
                </button>

                <div>
                  <div className="topbar-eyebrow" data-testid="topbar-eyebrow">
                    <span>{headerCopy.eyebrow}</span>
                    {healthState.kind === "error" && (
                      <span className="meta-badge contradicted">Máy chủ không phản hồi</span>
                    )}
                  </div>
                  <h1 className="topbar-title" data-testid="topbar-title">
                    {headerCopy.title}
                  </h1>
                </div>
              </div>

              <div className="topbar-right">
                {isDevOpen && devMode ? (
                  <div className="dev-exit-badge">
                    <span translate="no">VERIBRIEF_DEV_MODE=true</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="dev-exit-btn"
                      onClick={() => setIsDevOpen(false)}
                    >
                      Thoát Dev
                    </button>
                  </div>
                ) : isRunning ? (
                  <button
                    type="button"
                    className="btn btn-danger"
                    data-testid="cancel-run-btn"
                    onClick={handleCancelRun}
                  >
                    <Square size={15} aria-hidden="true" />
                    <span>Hủy tiến trình</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="synthesize-btn"
                    disabled={activeSources.length === 0 || serverAiUnavailable}
                    aria-describedby={
                      [
                        activeSources.length === 0 ? "missing-sources-notice" : null,
                        serverAiUnavailable ? "server-ai-unavailable-notice" : null,
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    onClick={() => handleSynthesizeUserBrief(false)}
                  >
                    <Zap size={16} aria-hidden="true" />
                    <span>Tổng hợp bản tin</span>
                  </button>
                )}
              </div>
            </header>

            <main id="main-workbench">
              {isDevOpen && devMode ? (
                <DevStudio
                  accessToken={auth.accessToken}
                  devOptions={devOptions}
                  onDevOptionsChange={setDevOptions}
                  healthLlm={health?.llm}
                  hasByok={Boolean(inputRun.byok)}
                  quickEngineLabel={quickRun.engineLabel}
                  quickEngineUnavailable={quickRun.unavailable}
                  inputEngineLabel={inputRun.engineLabel}
                  inputOptions={inputRun.options}
                  runState={devSession.runState}
                  activeResult={devSession.result}
                  sessionRuns={devSession.sessionHistory}
                  byokTriggerRef={devByokTriggerRef}
                  onOpenByok={handleOpenByok}
                  onRunWithDevInputs={handleRunDevInputs}
                  onInvalidDevInputs={devSession.reportInvalidRequest}
                  onQuickRunFollowedSources={() => handleSynthesizeUserBrief(true)}
                  onCancelRun={devSession.handleCancelRun}
                  onNotify={devSession.notifyResult}
                />
              ) : (
                <>
                  {serverAiUnavailable && (
                    <div
                      id="server-ai-unavailable-notice"
                      data-testid="server-ai-unavailable-notice"
                      role="status"
                      className="status-banner warning"
                    >
                      <AlertTriangle
                        size={18}
                        style={{ flexShrink: 0, marginTop: "2px" }}
                        aria-hidden="true"
                      />
                      <span>{SERVER_AI_UNAVAILABLE_MESSAGE}</span>
                    </div>
                  )}
                  {activeSources.length === 0 && (
                    <p
                      id="missing-sources-notice"
                      data-testid="missing-sources-notice"
                      role="status"
                      className="status-banner neutral"
                    >
                      {MISSING_SOURCES_MESSAGE}
                    </p>
                  )}
                  {activeNav === "brief" && (
                    <section
                      className="view-section"
                      data-testid="brief-view"
                      aria-label="Bản tin công nghệ đã kiểm chứng"
                    >
                      <FilterBar
                        profiles={profiles}
                        activeProfile={activeProfile}
                        days={days}
                        language={language}
                        activeSourcesCount={activeSources.length}
                        onSelectProfile={(id) => {
                          setActiveProfileId(id);
                          const nextProf = profiles.find((p) => p.id === id);
                          if (nextProf) {
                            notify(`Đã chuyển sang hồ sơ “${nextProf.name}”.`);
                          }
                        }}
                        onDaysChange={setDays}
                        onLanguageChange={setLanguage}
                        onJumpToSources={() => setActiveNav("sources")}
                        onUpdateProfile={handleUpdateProfile}
                        onNotify={notify}
                      />

                      <PipelineStepper
                        state={runState}
                        idleEngineLabel={USER_DEFAULT_ENGINE_LABEL}
                      />

                      {runState.error && (
                        <div
                          role="alert"
                          data-testid="error-banner"
                          className="status-banner error"
                        >
                          <AlertCircle
                            size={18}
                            style={{ flexShrink: 0, marginTop: "2px" }}
                            aria-hidden="true"
                          />
                          <div>
                            <div className="source-tag-group" style={{ marginBottom: "4px" }}>
                              <strong>Không thể hoàn tất bản tin</strong>
                              <span className="meta-badge contradicted" translate="no">
                                {runState.error.code}
                              </span>
                              {runState.error.stage && (
                                <span className="meta-badge ttl" translate="no">
                                  giai đoạn: {runState.error.stage}
                                </span>
                              )}
                            </div>
                            <p style={{ margin: 0 }}>
                              {runState.localValidationMessage
                                ?? formatErrorMessage(
                                  runState.error.code,
                                  runState.error.message,
                                  false,
                                  runState.error.error_kind,
                                )}
                            </p>
                          </div>
                        </div>
                      )}

                      {runState.phase === "cancelled" && (
                        <div
                          role="status"
                          aria-live="polite"
                          data-testid="cancelled-banner"
                          className="status-banner neutral"
                        >
                          <Ban
                            size={18}
                            style={{ flexShrink: 0, marginTop: "2px" }}
                            aria-hidden="true"
                          />
                          <span>
                            Đã hủy tiến trình kiểm chứng theo yêu cầu. Bạn có thể điều chỉnh bộ lọc
                            hoặc nguồn theo dõi rồi tổng hợp lại bất cứ lúc nào.
                          </span>
                        </div>
                      )}

                      {!displayedResult && runState.phase === "idle" && (
                        <FirstLoadEmptyState
                          profileName={activeProfile.name}
                          activeSourcesCount={activeSources.length}
                          isRunning={isRunning}
                          serverAiUnavailable={serverAiUnavailable}
                          onSynthesize={() => handleSynthesizeUserBrief(false)}
                          onOpenSources={() => setActiveNav("sources")}
                        />
                      )}

                      {displayedResult &&
                        (displayedResult.items.length === 0 ? (
                          <ZeroItemsState onAdjustFilters={() => setActiveNav("sources")} />
                        ) : (
                          <SplitWorkbench
                            key={displayedResult.run_id}
                            result={displayedResult}
                            onNotify={userSession.notifyResult}
                          />
                        ))}
                    </section>
                  )}

                  {activeNav === "sources" && (
                    <SourcesView
                      sources={sources}
                      latestResult={displayedResult}
                      serverAiUnavailable={serverAiUnavailable}
                      isSignedIn={isSignedIn}
                      syncing={accountSync.syncing}
                      pendingSources={pendingSources}
                      syncError={accountSync.syncError}
                      onRetrySync={accountSync.refreshAll}
                      onToggleSource={toggleSource}
                      onAddCustomSource={addCustomSource}
                      onRemoveCustomSource={removeCustomSource}
                      onSynthesize={() => handleSynthesizeUserBrief(false)}
                      onOpenBrief={() => setActiveNav("brief")}
                    />
                  )}

                  {activeNav === "profile" && (
                    <ProfileHistoryView
                      profiles={profiles}
                      activeProfileId={activeProfile.id}
                      history={sessionHistory}
                      isSignedIn={isSignedIn}
                      syncing={accountSync.syncing}
                      syncError={accountSync.syncError}
                      serverRuns={accountSync.serverRuns}
                      nextCursor={accountSync.nextCursor}
                      loadingRuns={accountSync.loadingRuns}
                      loadingMoreRuns={accountSync.loadingMoreRuns}
                      runsError={accountSync.runsError}
                      restoringRunId={accountSync.restoringRunId}
                      onRetrySync={accountSync.refreshAll}
                      onRefreshRuns={accountSync.refreshRuns}
                      onLoadMoreRuns={() => void accountSync.loadMoreRuns()}
                      onRestoreServerRun={(runId) => void handleRestoreServerRun(runId)}
                      onSelectProfile={setActiveProfileId}
                      onUpdateProfile={handleUpdateProfile}
                      onRestoreHistoryRun={handleRestoreHistoryRun}
                      onNotify={notify}
                    />
                  )}
                </>
              )}
            </main>
          </div>
        </div>
      </div>

      {auth.enabled && (
        <AuthModal
          open={authModalOpen}
          user={auth.user}
          onSendMagicLink={auth.sendMagicLink}
          onSignOut={async () => { await auth.signOut(); }}
          onClose={() => setAuthModalOpen(false)}
          returnFocusRef={authOpenerRef}
          fallbackFocusRef={isMobileViewport ? mobileMenuBtnRef : railAuthTriggerRef}
        />
      )}

      {isDevOpen && devMode && (
        <ByokModal
          open={byokModalOpen}
          value={byok}
          onSave={(next) => {
            setByok(next);
            notifyDev("Đã bật BYOK cho phiên Dev Studio.");
          }}
          onClear={() => {
            setByok({ apiKey: "" });
            setDevOptions((current) => ({ ...current, provider: "", model: "" }));
            notifyDev("Đã trở về cấu hình AI của máy chủ.");
          }}
          onClose={() => setByokModalOpen(false)}
          returnFocusRef={byokOpenerRef}
          fallbackFocusRef={devByokTriggerRef}
        />
      )}

      <div className="toast-host" aria-live="polite" data-testid="toast-host">
        {auth.signOutNotice && <div className="toast-pill">{auth.signOutNotice}</div>}
        {toasts.filter((toast) => !toast.workspace || toast.workspace === workspace).map((toast) => (
          <div key={toast.id} className="toast-pill">
            {toast.message}
          </div>
        ))}
      </div>
    </>
  );
}
