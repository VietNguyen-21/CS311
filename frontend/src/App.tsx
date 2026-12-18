import { AlertTriangle, Menu, Search, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  getCorpusStats,
  getDiscover,
  getHealth,
  postRetrieve,
} from "./api/client.ts";
import { isAbortError } from "./api/sse.ts";
import type {
  ByokConfig,
  CorpusStats,
  DiscoverCard,
  DiscoverTopic,
  Health,
  OutputLanguage,
  ProfileFiltersInput,
  RetrieveHit,
} from "./api/types.ts";
import { ArticleDetailView } from "./components/ArticleDetailView.tsx";
import { AuthModal } from "./components/AuthModal.tsx";
import { ByokModal } from "./components/ByokModal.tsx";
import { DevStudio } from "./components/DevStudio.tsx";
import { DiscoverView } from "./components/DiscoverView.tsx";
import type { DiscoverFeedState } from "./components/DiscoverView.tsx";
import { LeftRail } from "./components/LeftRail.tsx";
import type { UserNavTab } from "./components/LeftRail.tsx";
import { PersonalizationDrawer } from "./components/PersonalizationDrawer.tsx";
import type { PersonalizationApplyPayload } from "./components/PersonalizationDrawer.tsx";
import { ProfileHistoryView } from "./components/ProfileHistoryView.tsx";
import { SearchRetrievePanel } from "./components/SearchRetrievePanel.tsx";
import type { SearchState } from "./components/SearchRetrievePanel.tsx";
import { SourcesView } from "./components/SourcesView.tsx";
import {
  DEFAULT_DISCOVER_PROFILE,
  DEFAULT_PROFILE_SELECTION,
  MAX_SELECTED_ARTICLES,
  buildActiveProfileInput,
  buildArticleIdsBriefRequest,
  formatShortTimeVi,
  profileSelectionKey,
  resolveFollowableServerSources,
} from "./lib/discover.ts";
import type { ProfileSelection } from "./lib/discover.ts";
import {
  SERVER_AI_UNAVAILABLE_MESSAGE,
  USER_DEFAULT_ENGINE_LABEL,
  isServerAiAvailable,
  resolveStudioRun,
} from "./lib/llmProviders.ts";
import {
  formatErrorMessage,
  formatRetrieveError,
  sourceOverflowMessage,
} from "./lib/messages.ts";
import { createInitialProfiles, createInitialSources } from "./lib/presets.ts";
import type { FollowedSource, ProfileDetails, SessionRunRecord, UserProfile } from "./lib/presets.ts";
import { profileListIssue, profileRepairNotice } from "./lib/profileLimits.ts";
import {
  DEFAULT_TOP_K,
  INITIAL_DEV_OPTIONS,
  MAX_WEB_SOURCES,
  buildBriefRequest,
} from "./lib/requestBuilder.ts";
import type { DevOptionsDraft, SubmitBriefPayload } from "./lib/requestBuilder.ts";
import { useSupabaseAuth } from "./lib/supabaseAuth.ts";
import type { SupabaseAuthState } from "./lib/supabaseAuth.ts";
import {
  applyResolvedTheme,
  getSystemTheme,
  readThemePreference,
  resolveTheme,
  setThemePreference,
  subscribeSystemTheme,
} from "./lib/theme.ts";
import type { ResolvedTheme, ThemePreference } from "./lib/theme.ts";
import { useAccountSync } from "./lib/useAccountSync.ts";
import { useRunSession } from "./lib/useRunSession.ts";

type ActiveView = "discover" | "detail" | "sources" | "profile";

type HealthState =
  | { kind: "loading" }
  | { kind: "ready"; health: Health }
  | { kind: "error"; message: string };

interface ToastItem {
  id: number;
  message: string;
  workspace?: SessionRunRecord["source"];
}

interface LastVerifyRequest {
  articleIds: string[];
  title: string;
}

const VIEW_TITLES: Record<ActiveView, string> = {
  discover: "Khám phá",
  detail: "Kiểm chứng chi tiết",
  sources: "Kho nguồn",
  profile: "Hồ sơ & Lịch sử",
};

export function App() {
  const [healthState, setHealthState] = useState<HealthState>({ kind: "loading" });
  const [themePreference, setThemePrefState] = useState<ThemePreference>(readThemePreference);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(getSystemTheme);
  const [activeView, setActiveView] = useState<ActiveView>("discover");
  const health = healthState.kind === "ready" ? healthState.health : null;
  const auth = useSupabaseAuth(health?.auth?.enabled !== false);

  const resolvedTheme = resolveTheme(themePreference, systemTheme);

  const handleSelectThemePreference = useCallback((pref: ThemePreference) => {
    setThemePreference(pref);
    setThemePrefState(pref);
  }, []);

  useEffect(() => {
    return subscribeSystemTheme((next) => {
      setSystemTheme(next);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    getHealth(controller.signal)
      .then((nextHealth) => {
        if (!controller.signal.aborted) setHealthState({ kind: "ready", health: nextHealth });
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

  return (
    <AccountWorkspace
      key={auth.identityGeneration}
      auth={auth}
      healthState={healthState}
      themePreference={themePreference}
      resolvedTheme={resolvedTheme}
      onSelectThemePreference={handleSelectThemePreference}
      activeView={activeView}
      setActiveView={setActiveView}
    />
  );
}

function AccountWorkspace({
  auth,
  healthState,
  themePreference,
  resolvedTheme,
  onSelectThemePreference,
  activeView,
  setActiveView,
}: {
  auth: SupabaseAuthState;
  healthState: HealthState;
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  onSelectThemePreference: (pref: ThemePreference) => void;
  activeView: ActiveView;
  setActiveView: (view: ActiveView) => void;
}) {
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 900px)").matches
      : false,
  );
  const [isSearchOverlay, setIsSearchOverlay] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1023px)").matches
      : false,
  );
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [isDevOpen, setIsDevOpen] = useState(false);

  // Profiles, Discover filters & server corpus sources
  const [profiles, setProfiles] = useState<UserProfile[]>(createInitialProfiles);
  const [selection, setSelection] = useState<ProfileSelection>(DEFAULT_PROFILE_SELECTION);
  const profilesInitialized = useRef(false);
  const [activeTopic, setActiveTopic] = useState<DiscoverTopic>("for_you");
  const [days, setDays] = useState<number>(7);
  const [outputLanguage, setOutputLanguage] = useState<OutputLanguage>("vi");
  const [discoverReloadNonce, setDiscoverReloadNonce] = useState(0);
  const [discoverFeed, setDiscoverFeed] = useState<DiscoverFeedState>({ kind: "loading" });

  const [corpusStats, setCorpusStats] = useState<CorpusStats | null>(null);
  const [sources, setSources] = useState<FollowedSource[]>(createInitialSources);
  const sourcesRef = useRef(sources);
  const sourceWrites = useRef(new Map<string, boolean>());
  const [pendingSources, setPendingSources] = useState<ReadonlySet<string>>(() => new Set());
  const updateSources = useCallback((update: (current: FollowedSource[]) => FollowedSource[]) => {
    sourcesRef.current = update(sourcesRef.current);
    setSources(sourcesRef.current);
  }, []);

  // Shared multi-select basket (1..10) between Discover & Search
  const [selectedArticleIds, setSelectedArticleIds] = useState<string[]>([]);
  const [detailTitle, setDetailTitle] = useState<string>("Kiểm chứng chi tiết");
  const [staleSelectionError, setStaleSelectionError] = useState(false);
  const lastVerifyRef = useRef<LastVerifyRequest | null>(null);
  const pendingArticleIdsVerifyRef = useRef(false);
  const discoverScrollYRef = useRef(0);

  // Collapsible Search/Retrieve panel (RAM-preserved query & results)
  const [searchOpen, setSearchOpen] = useState(false);
  const searchModalOpen = isSearchOverlay && searchOpen && !isDevOpen;
  const [searchState, setSearchState] = useState<SearchState>({
    query: "",
    topic: "for_you",
    days: 7,
    loading: false,
    response: null,
    error: null,
  });
  const searchAbortRef = useRef<AbortController | null>(null);

  // Personalization drawer
  const [personalizeTarget, setPersonalizeTarget] = useState<ProfileSelection | null>(null);
  const personalizeOpen = personalizeTarget !== null;

  // Dev Studio BYOK + Auth modals
  const [byok, setByok] = useState<ByokConfig>({ apiKey: "" });
  const [byokModalOpen, setByokModalOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [devOptions, setDevOptions] = useState<DevOptionsDraft>(INITIAL_DEV_OPTIONS);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Focus refs
  const devByokTriggerRef = useRef<HTMLButtonElement>(null);
  const byokOpenerRef = useRef<HTMLElement | null>(null);
  const railAuthTriggerRef = useRef<HTMLButtonElement>(null);
  const authOpenerRef = useRef<HTMLElement | null>(null);
  const railSearchTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileSearchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchOpenerRef = useRef<HTMLElement | null>(null);
  const personalizeBtnRef = useRef<HTMLButtonElement>(null);
  const personalizeOpenerRef = useRef<HTMLElement | null>(null);
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null);
  const restoreMobileFocusRef = useRef(false);

  const health = healthState.kind === "ready" ? healthState.health : null;
  const devMode = health?.dev_mode === true;
  const serverAiUnavailable = health !== null && !isServerAiAvailable(health);
  const isSignedIn = auth.status === "signed_in" && auth.user !== null;
  const accountId = isSignedIn ? auth.user?.id ?? null : null;
  const accountActive = useRef(false);

  useLayoutEffect(() => {
    accountActive.current = true;
    return () => {
      accountActive.current = false;
    };
  }, []);

  const workspace = isDevOpen && devMode ? "dev" : "user";
  const workspaceRef = useRef(workspace);
  const restoreRequest = useRef<AbortController | null>(null);
  const quickRun = resolveStudioRun("quick", devOptions, health?.llm, byok);
  const inputRun = resolveStudioRun("input", devOptions, health?.llm, byok);

  const savedProfile = selection.kind === "saved" ? profiles.find((p) => p.id === selection.id) : undefined;
  const activeProfile = savedProfile ?? DEFAULT_DISCOVER_PROFILE;
  const activeProfileIssue = profileListIssue(activeProfile);
  const activeSelection = savedProfile ? selection : DEFAULT_PROFILE_SELECTION;
  const drawerProfile = personalizeTarget?.kind === "saved"
    ? profiles.find((profile) => profile.id === personalizeTarget.id) ?? activeProfile
    : DEFAULT_DISCOVER_PROFILE;
  const historyProfileKey = profileSelectionKey(activeSelection);
  const requestProfile = useMemo(
    () => buildActiveProfileInput(activeProfile, activeSelection), [activeProfile, activeSelection],
  );
  const filters = requestProfile.filters;
  const eligibilityKey = JSON.stringify([
    requestProfile.excluded_topics, filters?.source_ids, filters?.languages, filters?.content_kinds,
  ].map((values) => [...new Set(values ?? [])].sort()));

  useLayoutEffect(() => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    setSelectedArticleIds([]);
    setSearchState((prev) => ({ ...prev, loading: false, response: null, error: null }));
  }, [eligibilityKey, activeProfileIssue]);

  const activeSources = useMemo(() => sources.filter((s) => s.active), [sources]);

  const serverSourceOptions = useMemo(
    () => resolveFollowableServerSources(corpusStats, sources),
    [corpusStats, sources],
  );

  const hasCustomFilters =
    activeSelection.kind === "saved" ||
    filters !== undefined ||
    days !== 7;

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

  const handleProfilesHydrated = useCallback((hydrated: UserProfile[], firstSavedId: string | null) => {
    setProfiles(hydrated);
    if (!profilesInitialized.current) {
      profilesInitialized.current = true;
      setSelection(firstSavedId === null ? DEFAULT_PROFILE_SELECTION : { kind: "saved", id: firstSavedId });
    }
  }, []);

  const handleSourcesHydrated = useCallback(
    (hydrated: FollowedSource[]) => {
      updateSources(() => hydrated);
    },
    [updateSources],
  );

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
    () => (accountId ? auth.getAccessToken(accountId) : Promise.resolve(null)),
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
  const profileReady = auth.status !== "loading" && (!isSignedIn || accountSync.profileLoad.kind === "ready");
  const profileCanRun = profileReady && activeProfileIssue === null;
  const profileWritePending = useRef(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const profileLoadError = isSignedIn && accountSync.profileLoad.kind === "error"
    ? accountSync.profileLoad.message : null;

  const accessTokenRef = useRef<string | null>(auth.accessToken);
  accessTokenRef.current = auth.accessToken;
  const getCurrentAccessToken = useCallback(() => accessTokenRef.current, []);

  const userSession = useRunSession("user", notifyUser, {
    accountId,
    getAccessToken: getCurrentAccessToken,
    onRunCompleted: () => {
      pendingArticleIdsVerifyRef.current = false;
      setStaleSelectionError(false);
      if (isSignedIn) {
        accountSync.refreshRuns();
      }
    },
    onRunError: (err) => {
      if (pendingArticleIdsVerifyRef.current && err.status === 422 && err.code === "invalid_request") {
        setSelectedArticleIds([]);
        setStaleSelectionError(true);
      }
      pendingArticleIdsVerifyRef.current = false;
    },
  });

  const devSession = useRunSession("dev", notifyDev, {
    accountId,
    getAccessToken: getCurrentAccessToken,
  });

  const { runState, result: displayedResult, sessionHistory, handleCancelRun } = userSession;

  // Fetch /api/corpus/stats once for server-resolved source IDs (PersonalizationDrawer B1)
  useEffect(() => {
    const controller = new AbortController();
    void getCorpusStats(controller.signal)
      .then((stats) => {
        if (!controller.signal.aborted) {
          setCorpusStats(stats);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCorpusStats(null);
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!profileReady) {
      if (profileLoadError) {
        setDiscoverFeed({ kind: "error", code: "profile_unavailable", message: profileLoadError });
      } else {
        setDiscoverFeed({ kind: "loading" });
      }
      return;
    }
    if (activeProfileIssue) {
      setDiscoverFeed({ kind: "error", code: "profile_needs_repair", message: profileRepairNotice(activeProfileIssue) });
      return;
    }
    const controller = new AbortController();
    setDiscoverFeed({ kind: "loading" });

    const params = {
      topic: activeTopic,
      days,
      interests: requestProfile.interests,
      excludes: requestProfile.excluded_topics,
      sourceIds: filters?.source_ids,
      languages: filters?.languages,
      contentKinds: filters?.content_kinds,
    };

    void getDiscover(params, accessTokenRef.current, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setDiscoverFeed({ kind: "ready", data });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        const code = error instanceof ApiError ? error.code : "transport_error";
        const message =
          error instanceof ApiError
            ? formatErrorMessage(error.code, error.message)
            : "Không thể tải bản tin Khám phá từ máy chủ. Vui lòng thử lại.";
        setDiscoverFeed({ kind: "error", code, message });
      });

    return () => controller.abort();
  }, [
    activeTopic,
    days,
    profileReady,
    profileLoadError,
    activeProfileIssue,
    requestProfile,
    filters,
    discoverReloadNonce,
  ]);

  // Sync html[data-theme], theme-color, and html[data-mode]
  useEffect(() => {
    applyResolvedTheme(resolvedTheme, isDevOpen && devMode);
  }, [resolvedTheme, isDevOpen, devMode]);

  useEffect(() => {
    document.documentElement.setAttribute("data-mode", isDevOpen && devMode ? "dev" : "user");
  }, [isDevOpen, devMode]);

  // Force-exit Dev Studio if health reports dev_mode=false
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
    return () => {
      searchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 900px)");
    const searchMedia = window.matchMedia("(max-width: 1023px)");
    const sync = () => {
      setIsMobileViewport(media.matches);
      setIsSearchOverlay(searchMedia.matches);
      if (!media.matches) {
        restoreMobileFocusRef.current = false;
        setMobileRailOpen(false);
      }
    };
    sync();
    media.addEventListener("change", sync);
    searchMedia.addEventListener("change", sync);
    return () => {
      media.removeEventListener("change", sync);
      searchMedia.removeEventListener("change", sync);
    };
  }, []);

  const closeMobileRail = useCallback((restoreFocus = true) => {
    restoreMobileFocusRef.current = restoreFocus;
    setMobileRailOpen(false);
  }, []);

  useEffect(() => {
    if (!mobileRailOpen && restoreMobileFocusRef.current) {
      restoreMobileFocusRef.current = false;
      if (isMobileViewport && !byokModalOpen && !authModalOpen && !personalizeOpen && !searchOpen) {
        mobileMenuBtnRef.current?.focus();
      }
    }
  }, [mobileRailOpen, isMobileViewport, byokModalOpen, authModalOpen, personalizeOpen, searchOpen]);

  // Global keyboard shortcuts: Ctrl/Cmd+K & Escape hierarchy
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (isDevOpen || authModalOpen || byokModalOpen) return;
        event.preventDefault();
        setPersonalizeTarget(null);
        setMobileRailOpen(false);
        setSearchOpen((prev) => {
          if (!prev) {
            searchOpenerRef.current =
              document.activeElement instanceof HTMLElement && document.activeElement !== document.body
                ? document.activeElement
                : (isMobileViewport ? mobileSearchTriggerRef : railSearchTriggerRef).current;
          }
          return !prev;
        });
        return;
      }

      if (event.key === "Escape") {
        if (authModalOpen || byokModalOpen || personalizeOpen) return;
        if (searchOpen) {
          event.preventDefault();
          setSearchOpen(false);
        } else if (mobileRailOpen) {
          closeMobileRail(true);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isDevOpen, authModalOpen, byokModalOpen, personalizeOpen, searchOpen, mobileRailOpen, isMobileViewport, closeMobileRail]);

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

  const handleToggleSearch = useCallback((trigger?: HTMLElement | null) => {
    setPersonalizeTarget(null);
    setMobileRailOpen(false);
    setSearchOpen((prev) => {
      if (!prev) {
        searchOpenerRef.current = trigger ?? railSearchTriggerRef.current;
      }
      return !prev;
    });
  }, []);

  const handleOpenPersonalize = (trigger?: HTMLElement | null, target = activeSelection) => {
    if (!profileReady) return;
    personalizeOpenerRef.current = trigger ?? personalizeBtnRef.current;
    setPersonalizeTarget(target);
  };

  const handleUpdateProfile = async (
    target: ProfileSelection,
    updater: (prev: ProfileDetails) => ProfileDetails,
  ) => {
    if (!profileReady || profileWritePending.current) return false;
    const isDefault = target.kind === "default";
    const existing = isDefault ? DEFAULT_DISCOVER_PROFILE : profiles.find((p) => p.id === target.id);
    if (!existing) return false;
    const updated = updater(existing);
    if (updated === existing) return false;
    const issue = profileListIssue(updated);
    if (issue) {
      notifyUser(issue);
      return false;
    }
    let saved: UserProfile = isDefault
      ? { ...updated, id: crypto.randomUUID(), name: "Hồ sơ tùy chỉnh" }
      : { ...updated, id: target.id };
    if (isSignedIn) {
      profileWritePending.current = true;
      setSavingProfile(true);
      try {
        const stored = await accountSync.syncProfile({
          id: saved.id,
          name: saved.name,
          interests: saved.interests,
          excluded_topics: saved.excludes,
          description: saved.desc,
          // The draft list validation above rejects non-live kinds.
          filters: saved.filters as ProfileFiltersInput | undefined,
        });
        if (!stored) return false;
        saved = {
          ...saved,
          name: stored.name,
          desc: stored.description,
          interests: stored.interests,
          excludes: stored.excluded_topics,
          filters: stored.filters,
        };
      } finally {
        profileWritePending.current = false;
        setSavingProfile(false);
      }
    }
    setProfiles((prev) => isDefault ? [...prev, saved] : prev.map((p) => p.id === saved.id ? saved : p));
    if (isDefault && activeSelection.kind === "default") {
      setSelection((current) => current.kind === "default" ? { kind: "saved", id: saved.id } : current);
    }
    return true;
  };

  const handleApplyPersonalization = async (payload: PersonalizationApplyPayload) => {
    if (!profileReady || profileWritePending.current || !personalizeTarget) return false;
    const updatedProfile: ProfileDetails = {
      ...drawerProfile,
      interests: [...payload.interests],
      excludes: [...payload.excludes],
      filters: {
        source_ids: payload.sourceIds,
        languages: payload.articleLanguages,
        content_kinds: payload.contentKinds,
      },
    };

    const defaultUnchanged = personalizeTarget.kind === "default" &&
      !payload.excludes.length && !payload.sourceIds.length && !payload.articleLanguages.length &&
      payload.interests.join("\n") === drawerProfile.interests.join("\n");
    if (!defaultUnchanged && !await handleUpdateProfile(personalizeTarget, () => updatedProfile)) return false;
    setOutputLanguage(payload.outputLanguage);
    setDays(payload.days);
    notifyUser("Đã cập nhật tùy chỉnh Khám phá.");
    return true;
  };

  const handleResetPersonalization = async () => {
    if (!profileReady || profileWritePending.current || !personalizeTarget) return false;
    if (isSignedIn && personalizeTarget.kind === "saved") {
      const accepted = await handleUpdateProfile(personalizeTarget, (profile) => ({
        ...profile,
        interests: profile.defaultInterests,
        excludes: profile.defaultExcludes,
        filters: { source_ids: [], languages: [], content_kinds: [] },
      }));
      if (!accepted) return false;
    } else {
      setSelection(DEFAULT_PROFILE_SELECTION);
    }
    setOutputLanguage("vi");
    setDays(7);
    setActiveTopic("for_you");
    setDiscoverReloadNonce((n) => n + 1);

    notifyUser("Đã khôi phục thiết lập Khám phá mặc định.");
    return true;
  };

  // Multi-select basket toggle (1..10)
  const handleToggleSelectArticle = useCallback(
    (articleId: string) => {
      setSelectedArticleIds((prev) => {
        if (prev.includes(articleId)) {
          return prev.filter((id) => id !== articleId);
        }
        if (prev.length >= MAX_SELECTED_ARTICLES) {
          notifyUser("Tối đa 10 bài mỗi lượt kiểm chứng.");
          return prev;
        }
        return [...prev, articleId];
      });
    },
    [notifyUser],
  );

  // Two-step Search / Retrieve (POST /api/retrieve)
  const handleSubmitSearch = useCallback(() => {
    const trimmed = searchState.query.trim();
    if (!trimmed || !profileCanRun) return;

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setSearchState((prev) => ({
      ...prev,
      loading: true,
      error: null,
    }));

    void postRetrieve({
      request: {
        query: trimmed,
        profile: requestProfile,
        topic: searchState.topic,
        options: {
          days: searchState.days,
          limit: 10,
        },
      },
      accessToken: accessTokenRef.current,
      signal: controller.signal,
    })
      .then((response) => {
        if (searchAbortRef.current !== controller || controller.signal.aborted) return;
        setSearchState((prev) => ({
          ...prev,
          loading: false,
          response,
          error: null,
        }));
      })
      .catch((error: unknown) => {
        if (searchAbortRef.current !== controller || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        const code = error instanceof ApiError ? error.code : "transport_error";
        const stage = error instanceof ApiError ? error.stage : null;
        const errorKind = error instanceof ApiError ? error.error_kind : null;
        const message =
          error instanceof ApiError
            ? formatRetrieveError(error.code, error.stage, error.error_kind, error.message)
            : "Không thể kết nối tới dịch vụ tìm kiếm (/api/retrieve). Vui lòng thử lại.";
        setSearchState((prev) => ({
          ...prev,
          loading: false,
          response: null,
          error: { code, stage, errorKind, message },
        }));
      });
  }, [
    searchState.query,
    searchState.topic,
    searchState.days,
    profileCanRun,
    requestProfile,
  ]);

  // On-demand verify selected article IDs via POST /api/briefs/stream
  const handleVerifyArticleIds = useCallback(
    (articleIds: readonly string[], title: string) => {
      if (!profileCanRun || serverAiUnavailable || articleIds.length === 0) return;
      restoreRequest.current?.abort();

      if (activeView === "discover" && typeof window !== "undefined") {
        discoverScrollYRef.current = window.scrollY;
      }

      const request = buildArticleIdsBriefRequest({
        articleIds,
        profile: requestProfile,
        days,
        outputLanguage,
      });

      if (!request.article_ids || request.article_ids.length === 0) return;

      lastVerifyRef.current = { articleIds: [...request.article_ids], title };
      pendingArticleIdsVerifyRef.current = true;
      setStaleSelectionError(false);
      setDetailTitle(title);
      setSearchOpen(false);
      setIsDevOpen(false);
      setActiveView("detail");

      void userSession.executeStream(
        { request },
        {
          profileId: historyProfileKey,
          profileName: activeProfile.name,
          days,
          language: outputLanguage,
          engineLabel: USER_DEFAULT_ENGINE_LABEL,
        },
      );
    },
    [
      serverAiUnavailable,
      activeView,
      activeProfile,
      historyProfileKey,
      profileCanRun,
      requestProfile,
      days,
      outputLanguage,
      userSession,
      setActiveView,
    ],
  );

  const handleVerifySingleCard = useCallback(
    (card: DiscoverCard | RetrieveHit) => {
      handleVerifyArticleIds([card.article_id], card.title);
    },
    [handleVerifyArticleIds],
  );

  const handleVerifySelected = useCallback(() => {
    if (selectedArticleIds.length === 0) return;
    const count = selectedArticleIds.length;
    handleVerifyArticleIds(
      selectedArticleIds,
      count === 1 ? "Kiểm chứng bài viết đã chọn" : `Kiểm chứng bản tin (${count} bài nguồn)`,
    );
  }, [selectedArticleIds, handleVerifyArticleIds]);

  const handleBackToDiscover = useCallback(() => {
    setActiveView("discover");
    const targetScrollY = discoverScrollYRef.current;
    if (targetScrollY > 0 && typeof window !== "undefined") {
      requestAnimationFrame(() => {
        window.scrollTo(0, targetScrollY);
      });
    }
  }, [setActiveView]);

  const handleBackAndRefreshDiscover = useCallback(() => {
    setStaleSelectionError(false);
    setActiveView("discover");
    setDiscoverReloadNonce((n) => n + 1);
  }, [setActiveView]);

  const handleRetryVerify = useCallback(() => {
    if (!lastVerifyRef.current) return;
    handleVerifyArticleIds(lastVerifyRef.current.articleIds, lastVerifyRef.current.title);
  }, [handleVerifyArticleIds]);

  // Sources CRUD (for SourcesView & Dev Studio quick run)
  const hasFreeSourceSlot = () => {
    const activeCount = sourcesRef.current.filter((source) => source.active).length;
    const reservedCount = [...sourceWrites.current.values()].filter(Boolean).length;
    return activeCount + reservedCount < MAX_WEB_SOURCES;
  };

  const changeSource = async (id: string, activation: boolean, save: () => Promise<boolean>) => {
    sourceWrites.current.set(id, activation);
    setPendingSources(new Set(sourceWrites.current.keys()));
    try {
      return (await save()) && accountActive.current;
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
      notifyUser(
        `Chỉ có thể bật tối đa ${MAX_WEB_SOURCES} nguồn tin. Hãy tắt bớt nguồn hoặc chờ nguồn đang lưu.`,
      );
      return;
    }
    if (isSignedIn) {
      await changeSource(id, enabled, () => accountSync.syncSourceUpsert(target, enabled));
      return;
    }
    updateSources((current) =>
      current.map((source) => (source.id === id ? { ...source, active: enabled } : source)),
    );
  };

  const addCustomSource = async (draft: Omit<FollowedSource, "active">) => {
    const enabled = hasFreeSourceSlot();
    const source = { ...draft, active: enabled && !isSignedIn };
    updateSources((current) => [source, ...current]);
    if (
      isSignedIn &&
      !(await changeSource(source.id, enabled, () => accountSync.syncSourceUpsert(source, enabled)))
    ) {
      if (accountActive.current) {
        updateSources((current) => current.filter((item) => item.id !== source.id));
      }
      return;
    }
    notifyUser(
      enabled
        ? `Đã thêm nguồn “${source.name}” vào danh sách theo dõi.`
        : `Đã thêm nguồn “${source.name}” ở trạng thái tắt. Bạn có thể bật khi còn chỗ.`,
    );
  };

  const removeCustomSource = async (id: string) => {
    const target = sourcesRef.current.find((source) => source.id === id);
    if (!target || sourceWrites.current.has(id)) return;
    if (isSignedIn && !(await changeSource(id, false, () => accountSync.syncSourceDelete(target)))) {
      return;
    }
    updateSources((current) => current.filter((source) => source.id !== id));
    notifyUser("Đã xóa nguồn tin tùy chỉnh.");
  };

  // Dev Studio quick run (legacy web.sources path kept for Dev Studio only)
  const handleDevQuickRunFollowedSources = () => {
    if (!devMode) return;
    if (activeProfileIssue) {
      notifyDev(profileRepairNotice(activeProfileIssue));
      return;
    }
    if (activeSources.length > MAX_WEB_SOURCES) {
      notifyDev(sourceOverflowMessage(MAX_WEB_SOURCES));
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
      profileFilters: activeProfile.filters as ProfileFiltersInput | undefined,
      contentKinds: [],
      languagesText: "",
      topK: DEFAULT_TOP_K,
      days,
      outputLanguage,
      devOptions: quickRun.options,
    });

    if ("error" in built) {
      devSession.reportInvalidRequest(built.error);
      return;
    }

    void devSession.executeStream(
      built,
      {
        profileId: historyProfileKey,
        profileName: activeProfile.name,
        days,
        language: outputLanguage,
        engineLabel: quickRun.engineLabel,
      },
      quickRun.byok,
    );
  };

  const handleRunDevInputs = (payload: SubmitBriefPayload) => {
    void devSession.executeStream(
      payload,
      {
        profileId: historyProfileKey,
        profileName: "Dev Input Run",
        days: payload.request.options?.days ?? 7,
        language: payload.request.options?.language ?? "vi",
        engineLabel: inputRun.engineLabel,
      },
      inputRun.byok,
    );
  };

  const handleRestoreHistoryRun = (record: SessionRunRecord) => {
    restoreRequest.current?.abort();
    pendingArticleIdsVerifyRef.current = false;
    setStaleSelectionError(false);
    userSession.restoreRun(record);
    setDetailTitle(`${record.profileName} (${record.runId})`);
    setIsDevOpen(false);
    setActiveView("detail");
  };

  const handleRestoreServerRun = async (runId: string) => {
    restoreRequest.current?.abort();
    const controller = new AbortController();
    restoreRequest.current = controller;
    try {
      const detail = await accountSync.openServerRun(runId, controller.signal);
      if (!detail || controller.signal.aborted || !accountActive.current) return;
      pendingArticleIdsVerifyRef.current = false;
      setStaleSelectionError(false);
      userSession.restoreBriefResult(detail, USER_DEFAULT_ENGINE_LABEL);
      setDetailTitle(`${detail.profile.name} (${detail.run_id})`);
      setActiveView("detail");
    } finally {
      if (restoreRequest.current === controller) restoreRequest.current = null;
    }
  };

  const railNav: UserNavTab = activeView === "detail" ? "discover" : activeView;

  const freshnessLabel =
    discoverFeed.kind === "ready"
      ? [
          formatShortTimeVi(discoverFeed.data.generated_at)
            ? `Cập nhật ${formatShortTimeVi(discoverFeed.data.generated_at)}`
            : null,
          `${discoverFeed.data.total} bài`,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;

  return (
    <>
      <a href="#main-workbench" className="skip-link" inert={searchModalOpen}>
        Chuyển đến nội dung chính
      </a>

      <div
        className={`app-shell${railCollapsed ? " rail-collapsed" : ""}${mobileRailOpen ? " mobile-rail-open" : ""}${searchOpen && !isDevOpen ? " search-panel-open" : ""}`}
        data-testid="app-shell"
        inert={authModalOpen || personalizeOpen || (isDevOpen && devMode && byokModalOpen)}
      >
        <div
          className={`mobile-backdrop${mobileRailOpen ? " open" : ""}`}
          data-testid="mobile-backdrop"
          aria-hidden="true"
          onClick={() => closeMobileRail(true)}
        />

        <LeftRail
          activeNav={railNav}
          isDevOpen={isDevOpen && devMode}
          devMode={devMode}
          railCollapsed={railCollapsed}
          searchOpen={searchOpen && !isDevOpen}
          inert={(isMobileViewport && !mobileRailOpen) || searchModalOpen}
          isMobileDrawerOpen={isMobileViewport && mobileRailOpen}
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          serverAiUnavailable={serverAiUnavailable}
          authEnabled={auth.enabled}
          authLoading={auth.status === "loading"}
          authUser={auth.user}
          authTriggerRef={railAuthTriggerRef}
          searchTriggerRef={railSearchTriggerRef}
          activeFeedCount={activeSources.length}
          historyCount={isSignedIn ? accountSync.serverRuns.length : sessionHistory.length}
          onSelectNav={(nav) => {
            setIsDevOpen(false);
            setActiveView(nav);
            closeMobileRail(isMobileViewport && mobileRailOpen);
          }}
          onToggleSearch={handleToggleSearch}
          onToggleCollapse={setRailCollapsed}
          onSelectThemePreference={onSelectThemePreference}
          onOpenAuth={handleOpenAuth}
          onToggleDevStudio={() => {
            if (!devMode) return;
            setSearchOpen(false);
            setPersonalizeTarget(null);
            setIsDevOpen((prev) => !prev);
            closeMobileRail(isMobileViewport && mobileRailOpen);
          }}
        />

        {!isDevOpen && (
          <SearchRetrievePanel
            open={searchOpen}
            modal={isSearchOverlay}
            profileReady={profileCanRun}
            profileNotice={activeProfileIssue ? profileRepairNotice(activeProfileIssue) : null}
            state={searchState}
            selectedArticleIds={selectedArticleIds}
            serverAiUnavailable={serverAiUnavailable}
            devMode={devMode}
            returnFocusRef={searchOpenerRef}
            fallbackFocusRef={isMobileViewport ? mobileSearchTriggerRef : railSearchTriggerRef}
            onQueryChange={(query) => setSearchState((prev) => ({ ...prev, query }))}
            onTopicChange={(topic) => setSearchState((prev) => ({ ...prev, topic }))}
            onDaysChange={(nextDays) => setSearchState((prev) => ({ ...prev, days: nextDays }))}
            onSubmitSearch={handleSubmitSearch}
            onToggleSelectArticle={handleToggleSelectArticle}
            onClearSelection={() => setSelectedArticleIds([])}
            onVerifySingle={handleVerifySingleCard}
            onVerifySelected={handleVerifySelected}
            onClose={() => setSearchOpen(false)}
          />
        )}

        <div className="main-column" inert={(isMobileViewport && mobileRailOpen) || searchModalOpen}>
          <header className="topbar">
            <div className="topbar-inner">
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

                <div style={{ minWidth: 0 }}>
                  <h1 className="topbar-title" data-testid="topbar-title" style={{ margin: 0 }}>
                    {isDevOpen && devMode ? "Dev Studio & Đánh giá ADLC" : VIEW_TITLES[activeView]}
                  </h1>
                  {!isDevOpen && activeView === "discover" && freshnessLabel && (
                    <div className="topbar-meta" data-testid="discover-freshness">
                      {freshnessLabel}
                    </div>
                  )}
                  {healthState.kind === "error" && (
                    <span className="meta-badge contradicted">Máy chủ không phản hồi</span>
                  )}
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
                ) : (
                  <>
                    <button
                      ref={mobileSearchTriggerRef}
                      type="button"
                      className="mobile-icon-btn"
                      data-testid="mobile-search-btn"
                      aria-label="Mở Tìm kiếm và Truy xuất"
                      aria-expanded={searchOpen}
                      onClick={(event) => handleToggleSearch(event.currentTarget)}
                    >
                      <Search size={18} aria-hidden="true" />
                    </button>

                    {activeView === "discover" && selectedArticleIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-testid="topbar-basket-btn"
                        disabled={serverAiUnavailable}
                        aria-describedby={
                          serverAiUnavailable ? "server-ai-unavailable-notice" : undefined
                        }
                        onClick={handleVerifySelected}
                      >
                        <ShieldCheck size={14} aria-hidden="true" />
                        <span>Đã chọn {selectedArticleIds.length} bài · Kiểm chứng</span>
                      </button>
                    )}

                    {activeView === "discover" && (
                      <button
                        type="button"
                        className="mobile-icon-btn"
                        data-testid="mobile-personalize-btn"
                        aria-label="Mở bảng tùy chỉnh"
                        onClick={(event) => handleOpenPersonalize(event.currentTarget)}
                      >
                        <SlidersHorizontal size={18} aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </header>

          <div className="content-frame">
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
                  onQuickRunFollowedSources={handleDevQuickRunFollowedSources}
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
                      style={{ marginBottom: "16px" }}
                    >
                      <AlertTriangle
                        size={18}
                        style={{ flexShrink: 0, marginTop: "2px" }}
                        aria-hidden="true"
                      />
                      <span>{SERVER_AI_UNAVAILABLE_MESSAGE}</span>
                    </div>
                  )}

                  {activeView === "discover" && (
                    <DiscoverView
                      feedState={discoverFeed}
                      activeTopic={activeTopic}
                      days={days}
                      excludedCount={activeProfile.excludes.length}
                      hasCustomFilters={hasCustomFilters}
                      selectedArticleIds={selectedArticleIds}
                      serverAiUnavailable={serverAiUnavailable}
                      personalizeBtnRef={personalizeBtnRef}
                      onSelectTopic={(nextTopic) => {
                        setActiveTopic(nextTopic);
                        setSearchState((prev) => ({ ...prev, topic: nextTopic }));
                      }}
                      onOpenPersonalize={handleOpenPersonalize}
                      onRetryDiscover={(trigger) => {
                        if (activeProfileIssue) handleOpenPersonalize(trigger);
                        else if (profileReady) setDiscoverReloadNonce((n) => n + 1);
                        else accountSync.refreshAll();
                      }}
                      onToggleSelectArticle={handleToggleSelectArticle}
                      onClearSelection={() => setSelectedArticleIds([])}
                      onVerifySingle={handleVerifySingleCard}
                      onVerifySelected={handleVerifySelected}
                    />
                  )}

                  {activeView === "detail" && (
                    <ArticleDetailView
                      title={detailTitle}
                      runState={runState}
                      displayedResult={displayedResult}
                      staleSelectionError={staleSelectionError}
                      canRetry={lastVerifyRef.current !== null && !serverAiUnavailable}
                      onBackToDiscover={handleBackToDiscover}
                      onBackAndRefreshDiscover={handleBackAndRefreshDiscover}
                      onRetryVerify={handleRetryVerify}
                      onCancelRun={handleCancelRun}
                      onNotify={userSession.notifyResult}
                    />
                  )}

                  {activeView === "sources" && (
                    <SourcesView
                      sources={sources}
                      latestResult={displayedResult}
                      isSignedIn={isSignedIn}
                      syncing={accountSync.syncing}
                      pendingSources={pendingSources}
                      syncError={accountSync.syncError}
                      onRetrySync={accountSync.refreshAll}
                      onToggleSource={toggleSource}
                      onAddCustomSource={addCustomSource}
                      onRemoveCustomSource={removeCustomSource}
                      onOpenDiscover={() => setActiveView("discover")}
                      onOpenBrief={() => setActiveView("detail")}
                    />
                  )}

                  {activeView === "profile" && (
                    <ProfileHistoryView
                      profiles={profiles}
                      activeSelection={activeSelection}
                      profileReady={profileReady && !savingProfile}
                      history={sessionHistory}
                      isSignedIn={isSignedIn}
                      syncing={accountSync.syncing}
                      syncError={profileLoadError ?? accountSync.syncError}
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
                      onSelectProfile={(target) => {
                        if (!profileReady || profileWritePending.current) return;
                        setSelection(target);
                      }}
                      onRepairProfile={(target, trigger) => {
                        if (!profileReady || profileWritePending.current) return;
                        handleOpenPersonalize(trigger, target);
                      }}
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

      {!isDevOpen && (
        <PersonalizationDrawer
          open={personalizeOpen}
          isSignedIn={isSignedIn}
          activeProfile={drawerProfile}
          saving={savingProfile}
          serverSources={serverSourceOptions}
          outputLanguage={outputLanguage}
          days={days}
          returnFocusRef={personalizeOpenerRef}
          onApply={handleApplyPersonalization}
          onResetDefaults={handleResetPersonalization}
          onOpenSourcesView={() => setActiveView("sources")}
          onClose={() => setPersonalizeTarget(null)}
        />
      )}

      {auth.enabled && (
        <AuthModal
          open={authModalOpen}
          user={auth.user}
          onSendMagicLink={auth.sendMagicLink}
          onSignOut={async () => {
            await auth.signOut();
          }}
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
        {toasts
          .filter((toast) => !toast.workspace || toast.workspace === workspace)
          .map((toast) => (
            <div key={toast.id} className="toast-pill">
              {toast.message}
            </div>
          ))}
      </div>
    </>
  );
}
