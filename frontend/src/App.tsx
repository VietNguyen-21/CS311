import { AlertCircle, Ban, Menu, Square, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, getHealth, streamBrief } from "./api/client.ts";
import { isAbortError } from "./api/sse.ts";
import type { BriefResult, ByokConfig, Health, OutputLanguage } from "./api/types.ts";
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
import { formatErrorMessage } from "./lib/messages.ts";
import {
  applyStreamFrame,
  createInitialRunState,
  createRunningState,
  finishRun,
} from "./lib/pipelineState.ts";
import type { PipelineRunState } from "./lib/pipelineState.ts";
import {
  computeTotalLatencyMs,
  countResultClaims,
  createInitialProfiles,
  createInitialSources,
} from "./lib/presets.ts";
import type {
  FollowedSource,
  SessionRunRecord,
  UserProfile,
} from "./lib/presets.ts";
import {
  INITIAL_DEV_OPTIONS,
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
}

const NAV_HEADERS: Record<UserNavTab, { eyebrow: string; title: string }> = {
  brief: {
    eyebrow: "Ấn phẩm xác minh theo hồ sơ · Kiểm chứng câu gốc 0-based",
    title: "Bản tin công nghệ hôm nay",
  },
  sources: {
    eyebrow: "SafeFetcher · Kiểm duyệt SSRF & robots.txt",
    title: "Kho nguồn & Tin tức theo dõi",
  },
  profile: {
    eyebrow: "Cá nhân hóa chủ đề & Lưu trữ phiên đọc trong RAM",
    title: "Hồ sơ quan tâm & Lịch sử phiên",
  },
};

export function App() {
  const [healthState, setHealthState] = useState<HealthState>({ kind: "loading" });
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [themeAnim, setThemeAnim] = useState<"none" | "to-night" | "to-day">("none");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [activeNav, setActiveNav] = useState<UserNavTab>("brief");
  const [isDevOpen, setIsDevOpen] = useState(false);

  const [profiles, setProfiles] = useState<UserProfile[]>(createInitialProfiles);
  const [activeProfileId, setActiveProfileId] = useState<string>("ai-rag");
  const [days, setDays] = useState<number>(7);
  const [language, setLanguage] = useState<OutputLanguage>("vi");
  const [sources, setSources] = useState<FollowedSource[]>(createInitialSources);

  const [byok, setByok] = useState<ByokConfig>({ apiKey: "" });
  const [byokModalOpen, setByokModalOpen] = useState(false);

  const [runState, setRunState] = useState<PipelineRunState>(createInitialRunState);
  const [activeResult, setActiveResult] = useState<BriefResult | null>(null);
  const [sessionHistory, setSessionHistory] = useState<SessionRunRecord[]>([]);
  const [devOptions, setDevOptions] = useState<DevOptionsDraft>(INITIAL_DEV_OPTIONS);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const byokTriggerRef = useRef<HTMLButtonElement>(null);
  const byokOpenerRef = useRef<HTMLElement | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);
  const themeAnimTimerRef = useRef<number | null>(null);

  const hasByok = byok.apiKey.trim().length > 0;
  const devMode = healthState.kind === "ready" && healthState.health.dev_mode === true;
  const isRunning = runState.phase === "running";

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0],
    [profiles, activeProfileId],
  );

  const activeSources = useMemo(
    () => sources.filter((s) => s.active),
    [sources],
  );

  const notify = useCallback((message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3400);
  }, []);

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

  useEffect(() => {
    const controller = new AbortController();
    getHealth(controller.signal)
      .then((health) => {
        if (!controller.signal.aborted) {
          setHealthState({ kind: "ready", health });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        const message =
          error instanceof ApiError
            ? formatErrorMessage(error.code, error.message)
            : "Không thể kết nối tới máy chủ kiểm chứng (/api/health).";
        setHealthState({ kind: "error", message });
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && mobileRailOpen) {
        setMobileRailOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileRailOpen]);

  useEffect(() => {
    return () => {
      runAbortRef.current?.abort();
      if (themeAnimTimerRef.current !== null) {
        window.clearTimeout(themeAnimTimerRef.current);
      }
    };
  }, []);

  const handleOpenByok = useCallback((trigger?: HTMLElement | null) => {
    byokOpenerRef.current =
      trigger ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null) ??
      byokTriggerRef.current;
    setByokModalOpen(true);
    setMobileRailOpen(false);
  }, []);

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
      }, 760);
    } else {
      setThemeAnim("none");
    }
    setTheme(next);
  };

  const handleUpdateProfile = (
    profileId: string,
    updater: (prev: UserProfile) => UserProfile,
  ) => {
    setProfiles((prev) => prev.map((p) => (p.id === profileId ? updater(p) : p)));
  };

  const handleCancelRun = () => {
    const controller = runAbortRef.current;
    if (controller) {
      controller.abort();
      runAbortRef.current = null;
    }
    setRunState((prev) => finishRun(prev, "cancelled"));
    notify("Đã hủy tiến trình kiểm chứng.");
  };

  const executeStream = async (
    payload: SubmitBriefPayload,
    meta: {
      source: "user" | "dev";
      profileId: string;
      profileName: string;
      days: number;
      language: OutputLanguage;
      pipelineLabel: string;
    },
  ) => {
    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;

    let latestState = createRunningState(hasByok ? "byok" : "local");
    setRunState(latestState);

    try {
      const outcome = await streamBrief({
        request: payload.request,
        files: payload.files,
        byok: hasByok ? byok : undefined,
        signal: controller.signal,
        onFrame: (frame) => {
          if (controller.signal.aborted) return;
          latestState = applyStreamFrame(latestState, frame);
          setRunState(latestState);
        },
      });

      if (outcome.status === "aborted" && runAbortRef.current === controller) {
        latestState = finishRun(latestState, "cancelled");
        setRunState(latestState);
        return;
      }

      if (latestState.phase === "completed" && latestState.result) {
        const result = latestState.result;
        setActiveResult(result);
        const { supported, contradicted } = countResultClaims(result);
        const durationMs = computeTotalLatencyMs(result, latestState.totalDurationMs);
        const record: SessionRunRecord = {
          id: `${result.run_id}-${Date.now()}`,
          runId: result.run_id,
          createdAt: result.created_at,
          profileId: meta.profileId,
          profileName: meta.profileName,
          days: meta.days,
          language: meta.language,
          runMode: result.run_mode,
          source: meta.source,
          pipelineLabel: meta.pipelineLabel,
          itemCount: result.items.length,
          supportedCount: supported,
          contradictedCount: contradicted,
          durationMs,
          result,
        };
        setSessionHistory((prev) => [record, ...prev]);
        notify(
          `Hoàn tất tổng hợp (${result.items.length} bài · ${supported} nhận định xác minh).`,
        );
      }
    } catch (error: unknown) {
      if (runAbortRef.current !== controller) return;
      if (controller.signal.aborted || isAbortError(error)) {
        setRunState((prev) => finishRun(prev, "cancelled"));
        return;
      }

      const detail =
        error instanceof ApiError
          ? { code: error.code, message: error.message, stage: error.stage }
          : {
              code: "transport_error",
              message: "Không thể kết nối tới máy chủ kiểm chứng.",
              stage: null,
            };

      setRunState((prev) => finishRun(prev, "failed", detail));
    } finally {
      if (runAbortRef.current === controller) {
        runAbortRef.current = null;
      }
    }
  };

  const handleSynthesizeUserBrief = (includeDevOverrides = false) => {
    const built = buildBriefRequest({
      source: {
        tab: "sources",
        sources: activeSources.map((s) => ({
          kind: s.kind,
          locator: s.locator,
          name: s.name,
        })),
      },
      profileName: activeProfile.name,
      interests: activeProfile.interests,
      excluded: activeProfile.excludes,
      description: activeProfile.desc,
      contentKinds: [],
      languagesText: "",
      topK: 10,
      days,
      outputLanguage: language,
      devOptions: includeDevOverrides && devMode ? devOptions : undefined,
    });

    if ("error" in built) {
      notify(built.error);
      setRunState((prev) => ({
        ...prev,
        error: { code: "invalid_request", message: built.error, stage: null },
      }));
      return;
    }

    if (!includeDevOverrides && activeNav !== "brief") {
      setActiveNav("brief");
    }

    const label =
      includeDevOverrides && devOptions.enabled
        ? `${devOptions.backend}/${devOptions.embedding}${devOptions.verify ? "" : "-noverify"}`
        : hasByok
          ? `byok/${byok.model?.trim() || "default"}`
          : "local/bm25-lsa";

    void executeStream(built, {
      source: includeDevOverrides ? "dev" : "user",
      profileId: activeProfile.id,
      profileName: activeProfile.name,
      days,
      language,
      pipelineLabel: label,
    });
  };

  const handleRunDevInputs = (payload: SubmitBriefPayload) => {
    const label = devOptions.enabled
      ? `${devOptions.backend}/${devOptions.embedding}${devOptions.verify ? "" : "-noverify"}`
      : hasByok
        ? `byok/${byok.model?.trim() || "default"}`
        : "local/dev-input";

    void executeStream(payload, {
      source: "dev",
      profileId: activeProfile.id,
      profileName: "Dev Input Run",
      days: payload.request.options?.days ?? 7,
      language: payload.request.options?.language ?? "vi",
      pipelineLabel: label,
    });
  };

  const handleRestoreHistoryRun = (record: SessionRunRecord) => {
    setActiveResult(record.result);
    setRunState({
      ...createInitialRunState(),
      phase: "completed",
      runId: record.runId,
      runMode: record.runMode,
      backend: record.result.backend,
      verificationBackend: record.result.verification_backend,
      result: record.result,
      totalDurationMs: record.durationMs,
      steps: createInitialRunState().steps.map((s) => ({ ...s, status: "ok" })),
    });
    setIsDevOpen(false);
    setActiveNav("brief");
    notify(`Đã mở lại bản tin “${record.profileName}” (${record.runId}).`);
  };

  const displayedResult =
    runState.phase === "completed" && runState.result ? runState.result : activeResult;

  const headerCopy =
    isDevOpen && devMode
      ? {
          eyebrow: "ENGINEERING CONSOLE · VERIBRIEF_DEV_MODE=true",
          title: "Dev Studio & ADLC Evaluation",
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
        inert={byokModalOpen}
      >
        <div
          className={`mobile-backdrop${mobileRailOpen ? " open" : ""}`}
          data-testid="mobile-backdrop"
          aria-hidden="true"
          onClick={() => setMobileRailOpen(false)}
        />

        <LeftRail
          activeNav={activeNav}
          isDevOpen={isDevOpen && devMode}
          devMode={devMode}
          railCollapsed={railCollapsed}
          theme={theme}
          themeAnim={themeAnim}
          hasByok={hasByok}
          byokModel={byok.model}
          briefCount={displayedResult?.items.length ?? 0}
          activeFeedCount={activeSources.length}
          historyCount={sessionHistory.length}
          onSelectNav={(nav) => {
            setIsDevOpen(false);
            setActiveNav(nav);
            setMobileRailOpen(false);
          }}
          onToggleCollapse={setRailCollapsed}
          onOpenByok={handleOpenByok}
          onToggleTheme={handleToggleTheme}
          onToggleDevStudio={() => {
            if (!devMode) return;
            setIsDevOpen((prev) => !prev);
            setMobileRailOpen(false);
          }}
          byokTriggerRef={byokTriggerRef}
        />

        <div className="main-column">
          <div className="content-frame">
            <header className="topbar">
              <div className="topbar-left">
                <button
                  type="button"
                  className="mobile-menu-btn"
                  data-testid="mobile-menu-btn"
                  aria-label="Mở thanh điều hướng"
                  onClick={() => setMobileRailOpen((prev) => !prev)}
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
                    disabled={activeSources.length === 0}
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
                  devOptions={devOptions}
                  onDevOptionsChange={setDevOptions}
                  hasByok={hasByok}
                  byokModel={byok.model}
                  runState={runState}
                  latestResult={displayedResult}
                  sessionRuns={sessionHistory}
                  onOpenByok={handleOpenByok}
                  onRunWithDevInputs={handleRunDevInputs}
                  onQuickRunFollowedSources={() => handleSynthesizeUserBrief(true)}
                  onCancelRun={handleCancelRun}
                  onNotify={notify}
                />
              ) : (
                <>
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
                        hasByok={hasByok}
                        byokModel={byok.model}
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
                              {formatErrorMessage(runState.error.code, runState.error.message)}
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
                          onSynthesize={() => handleSynthesizeUserBrief(false)}
                          onOpenSources={() => setActiveNav("sources")}
                        />
                      )}

                      {displayedResult &&
                        (displayedResult.items.length === 0 ? (
                          <ZeroItemsState onAdjustFilters={() => setActiveNav("sources")} />
                        ) : (
                          <SplitWorkbench result={displayedResult} onNotify={notify} />
                        ))}
                    </section>
                  )}

                  {activeNav === "sources" && (
                    <SourcesView
                      sources={sources}
                      latestResult={displayedResult}
                      onToggleSource={(id) => {
                        setSources((prev) =>
                          prev.map((item) =>
                            item.id === id ? { ...item, active: !item.active } : item,
                          ),
                        );
                      }}
                      onAddCustomSource={(source) =>
                        setSources((prev) => [source, ...prev])
                      }
                      onRemoveCustomSource={(id) => {
                        setSources((prev) => prev.filter((item) => item.id !== id));
                        notify("Đã xóa nguồn tin tùy chỉnh.");
                      }}
                      onSynthesize={() => handleSynthesizeUserBrief(false)}
                      onOpenBrief={() => setActiveNav("brief")}
                      onNotify={notify}
                    />
                  )}

                  {activeNav === "profile" && (
                    <ProfileHistoryView
                      profiles={profiles}
                      activeProfileId={activeProfile.id}
                      history={sessionHistory}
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

      <ByokModal
        open={byokModalOpen}
        value={byok}
        onSave={(next) => {
          setByok(next);
          notify(`Đã áp dụng BYOK (${next.model || "mô hình mặc định"}) trong bộ nhớ phiên.`);
        }}
        onClear={() => {
          setByok({ apiKey: "" });
          notify("Đang sử dụng AI Máy chủ (Miễn phí).");
        }}
        onClose={() => setByokModalOpen(false)}
        returnFocusRef={byokOpenerRef}
        fallbackFocusRef={byokTriggerRef}
      />

      <div className="toast-host" aria-live="polite" data-testid="toast-host">
        {toasts.map((toast) => (
          <div key={toast.id} className="toast-pill">
            {toast.message}
          </div>
        ))}
      </div>
    </>
  );
}
