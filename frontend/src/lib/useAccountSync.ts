import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ApiError,
  createMySource,
  deleteMySource,
  getMyProfiles,
  getMyRunDetail,
  getMyRuns,
  getMySources,
  putMyProfile,
} from "../api/client.ts";
import { isAbortError } from "../api/sse.ts";
import type {
  BriefResult,
  PersonalSource,
  Profile,
  RunSummary,
} from "../api/types.ts";
import { formatErrorMessage } from "./messages.ts";
import { createInitialProfiles, createInitialSources } from "./presets.ts";
import type { FollowedSource, UserProfile } from "./presets.ts";

export interface AccountSyncOptions {
  signedIn: boolean;
  userId: string | null;
  getAccessToken: () => Promise<string | null>;
  onProfilesHydrated: (profiles: UserProfile[], firstSavedId: string | null) => void;
  onSourcesHydrated: (sources: FollowedSource[]) => void;
  onSourceServerIdLinked: (localId: string, serverSource: PersonalSource) => void;
  onNotify: (message: string) => void;
}

export interface AccountSyncState {
  profileLoad: { kind: "loading" | "ready" } | { kind: "error"; message: string };
  syncing: boolean;
  syncError: string | null;
  serverRuns: RunSummary[];
  nextCursor: string | null;
  loadingRuns: boolean;
  loadingMoreRuns: boolean;
  runsError: string | null;
  restoringRunId: string | null;
  refreshAll: () => void;
  refreshRuns: () => void;
  loadMoreRuns: () => Promise<void>;
  openServerRun: (runId: string, cancel: AbortSignal) => Promise<BriefResult | null>;
  syncProfile: (profile: UserProfile) => Promise<void>;
  syncSourceUpsert: (source: FollowedSource, enabled: boolean) => Promise<boolean>;
  syncSourceDelete: (source: FollowedSource) => Promise<boolean>;
}

function sourceKey(kind: string, locator: string): string {
  return `${kind}::${locator}`;
}

function toDisplayDomain(kind: PersonalSource["kind"], locator: string): string {
  if (kind === "arxiv") return `arxiv.org/list/${locator}`;
  if (kind === "github") return `github.com/${locator}`;
  try {
    const parsed = new URL(locator);
    return `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}`.slice(0, 48);
  } catch {
    return locator.slice(0, 48);
  }
}

function toFollowedSource(source: PersonalSource): FollowedSource {
  const displayDomain = toDisplayDomain(source.kind, source.locator);
  const name = source.name.trim() || displayDomain;
  const ttlLabel =
    source.retention_hours !== null
      ? `Cá nhân · Lưu ${source.retention_hours} giờ`
      : source.kind === "rss"
        ? "RSS cá nhân"
        : source.kind === "github"
          ? "GitHub cá nhân"
          : source.kind === "arxiv"
            ? "arXiv cá nhân"
            : "Trang web cá nhân";
  return {
    id: `me-${source.id}`,
    serverId: source.id,
    retentionHours: source.retention_hours,
    name,
    kind: source.kind,
    locator: source.locator,
    displayDomain,
    category: source.kind === "arxiv" ? "ai" : "infra",
    ttlLabel,
    active: source.enabled,
    custom: true,
    desc: "Nguồn tin cá nhân được đồng bộ với tài khoản của bạn — thu thập an toàn qua SafeFetcher.",
  };
}

export function mergeServerProfiles(serverProfiles: readonly Profile[]): UserProfile[] {
  const defaults = createInitialProfiles();
  if (serverProfiles.length === 0) {
    return defaults;
  }

  const byId = new Map<string, Profile>();
  for (const prof of serverProfiles) {
    byId.set(prof.id, prof);
  }

  const merged: UserProfile[] = defaults.map((preset) => {
    const remote = byId.get(preset.id);
    if (!remote) return preset;
    byId.delete(preset.id);
    return {
      ...preset,
      name: remote.name,
      desc: remote.description,
      filters: remote.filters,
      interests: [...remote.interests],
      excludes: [...remote.excluded_topics],
    };
  });

  for (const remote of byId.values()) {
    merged.push({
      id: remote.id,
      name: remote.name,
      desc: remote.description,
      filters: remote.filters,
      defaultInterests: [...remote.interests],
      defaultExcludes: [...remote.excluded_topics],
      interests: [...remote.interests],
      excludes: [...remote.excluded_topics],
    });
  }

  return merged;
}

export function mergeServerSources(serverSources: readonly PersonalSource[]): FollowedSource[] {
  const presets = createInitialSources();
  if (serverSources.length === 0) {
    return presets;
  }

  const byKey = new Map<string, PersonalSource>();
  for (const source of serverSources) {
    byKey.set(sourceKey(source.kind, source.locator), source);
  }

  const mergedPresets = presets.map((preset) => {
    const key = sourceKey(preset.kind, preset.locator);
    const remote = byKey.get(key);
    if (!remote) return preset;
    byKey.delete(key);
    return {
      ...preset,
      serverId: remote.id,
      retentionHours: remote.retention_hours,
      active: remote.enabled,
    };
  });

  const personalCustom = Array.from(byKey.values()).map(toFollowedSource);
  return [...personalCustom, ...mergedPresets];
}

function formatAccountError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return formatErrorMessage(error.code, error.message);
  }
  return fallback;
}

export function useAccountSync({
  signedIn,
  userId,
  getAccessToken,
  onProfilesHydrated,
  onSourcesHydrated,
  onSourceServerIdLinked,
  onNotify,
}: AccountSyncOptions): AccountSyncState {
  const [profileLoad, setProfileLoad] = useState<AccountSyncState["profileLoad"]>({ kind: "loading" });
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [serverRuns, setServerRuns] = useState<RunSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [loadingMoreRuns, setLoadingMoreRuns] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [restoringRunId, setRestoringRunId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const scopeRef = useRef<AbortController | null>(null);
  const runsAbortRef = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const scope = new AbortController();
    scopeRef.current = scope;
    return () => {
      scopeRef.current = null;
      scope.abort();
      runsAbortRef.current?.abort();
    };
  }, [userId]);
  const callbacksRef = useRef({
    getAccessToken,
    onProfilesHydrated,
    onSourcesHydrated,
    onSourceServerIdLinked,
    onNotify,
  });
  callbacksRef.current = {
    getAccessToken,
    onProfilesHydrated,
    onSourcesHydrated,
    onSourceServerIdLinked,
    onNotify,
  };

  useEffect(() => {
    const scope = scopeRef.current;
    if (!signedIn || !userId || !scope) return;
    const controller = new AbortController();
    setSyncing(true);
    setSyncError(null);
    setLoadingRuns(true);
    setRunsError(null);

    void (async () => {
      try {
        const token = await callbacksRef.current.getAccessToken();
        if (controller.signal.aborted || scope.signal.aborted) return;
        if (!token) {
          const message = "Không thể lấy phiên đăng nhập để đồng bộ hồ sơ. Vui lòng thử lại.";
          setProfileLoad({ kind: "error", message });
          setSyncError(message);
          return;
        }

        const [profilesRes, sourcesRes, runsRes] = await Promise.allSettled([
          getMyProfiles(token, controller.signal),
          getMySources(token, controller.signal),
          getMyRuns(token, { limit: 20 }, controller.signal),
        ]);

        if (controller.signal.aborted || scope.signal.aborted) return;

        let firstSyncError: string | null = null;
        if (profilesRes.status === "fulfilled") {
          callbacksRef.current.onProfilesHydrated(mergeServerProfiles(profilesRes.value), profilesRes.value[0]?.id ?? null);
          setProfileLoad({ kind: "ready" });
        } else if (!isAbortError(profilesRes.reason)) {
          firstSyncError = formatAccountError(
            profilesRes.reason,
            "Không thể đồng bộ hồ sơ quan tâm từ máy chủ.",
          );
          setProfileLoad({ kind: "error", message: firstSyncError });
        }

        if (sourcesRes.status === "fulfilled") {
          callbacksRef.current.onSourcesHydrated(mergeServerSources(sourcesRes.value));
        } else if (!isAbortError(sourcesRes.reason) && !firstSyncError) {
          firstSyncError = formatAccountError(
            sourcesRes.reason,
            "Không thể đồng bộ danh sách nguồn tin từ máy chủ.",
          );
        }

        if (runsRes.status === "fulfilled") {
          setServerRuns(runsRes.value.items);
          setNextCursor(runsRes.value.next_cursor);
          setRunsError(null);
        } else if (!isAbortError(runsRes.reason)) {
          setRunsError(
            formatAccountError(runsRes.reason, "Không thể tải lịch sử phiên từ máy chủ."),
          );
        }

        setSyncError(firstSyncError);
      } catch (error: unknown) {
        if (!controller.signal.aborted && !scope.signal.aborted && !isAbortError(error)) {
          const message = formatAccountError(error, "Không thể đồng bộ hồ sơ quan tâm từ máy chủ.");
          setProfileLoad({ kind: "error", message });
          setSyncError(message);
        }
      } finally {
        if (!controller.signal.aborted && !scope.signal.aborted) {
          setSyncing(false);
          setLoadingRuns(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [signedIn, userId, reloadNonce]);

  const refreshAll = useCallback(() => {
    if (!signedIn) return;
    setReloadNonce((n) => n + 1);
  }, [signedIn]);

  const refreshRuns = useCallback(() => {
    if (!signedIn) return;
    runsAbortRef.current?.abort();
    const controller = new AbortController();
    runsAbortRef.current = controller;
    setLoadingRuns(true);
    setRunsError(null);

    void (async () => {
      try {
        const token = await callbacksRef.current.getAccessToken();
        if (controller.signal.aborted || !token) return;
        const page = await getMyRuns(token, { limit: 20 }, controller.signal);
        if (controller.signal.aborted) return;
        setServerRuns(page.items);
        setNextCursor(page.next_cursor);
      } catch (error: unknown) {
        if (controller.signal.aborted || isAbortError(error)) return;
        setRunsError(formatAccountError(error, "Không thể tải lịch sử phiên từ máy chủ."));
      } finally {
        if (!controller.signal.aborted && runsAbortRef.current === controller) {
          runsAbortRef.current = null;
          setLoadingRuns(false);
        }
      }
    })();
  }, [signedIn]);

  const loadMoreRuns = useCallback(async () => {
    const signal = scopeRef.current?.signal;
    if (!signal || !signedIn || !nextCursor || loadingMoreRuns) return;
    setLoadingMoreRuns(true);
    setRunsError(null);
    try {
      const token = await callbacksRef.current.getAccessToken();
      if (!token || signal.aborted) return;
      const page = await getMyRuns(token, { limit: 20, cursor: nextCursor }, signal);
      if (signal.aborted) return;
      setServerRuns((prev) => {
        const existing = new Set(prev.map((item) => item.run_id));
        const fresh = page.items.filter((item) => !existing.has(item.run_id));
        return [...prev, ...fresh];
      });
      setNextCursor(page.next_cursor);
    } catch (error: unknown) {
      if (!signal.aborted && !isAbortError(error)) {
        setRunsError(formatAccountError(error, "Không thể tải thêm lịch sử phiên."));
      }
    } finally {
      if (!signal.aborted) setLoadingMoreRuns(false);
    }
  }, [signedIn, nextCursor, loadingMoreRuns]);

  const openServerRun = useCallback(
    async (runId: string, cancel: AbortSignal): Promise<BriefResult | null> => {
      const accountScope = scopeRef.current?.signal;
      if (!accountScope || !signedIn) return null;
      const signal = AbortSignal.any([accountScope, cancel]);
      setRestoringRunId(runId);
      try {
        const token = await callbacksRef.current.getAccessToken();
        if (!token || signal.aborted) return null;
        const detail = await getMyRunDetail(token, runId, signal);
        if (signal.aborted) return null;
        if ("items" in detail && detail.status === "completed" && detail.workspace === "user" && detail.verified) {
          return detail;
        }
        callbacksRef.current.onNotify(
          "Phiên này không có bản tin đã kiểm chứng trong không gian Người dùng.",
        );
        return null;
      } catch (error: unknown) {
        if (!signal.aborted && !isAbortError(error)) {
          callbacksRef.current.onNotify(
            formatAccountError(error, "Không thể mở lại bản tin đã lưu từ máy chủ."),
          );
        }
        return null;
      } finally {
        if (!accountScope.aborted) setRestoringRunId((current) => (current === runId ? null : current));
      }
    },
    [signedIn],
  );

  const syncProfile = useCallback(
    async (profile: UserProfile): Promise<void> => {
      const signal = scopeRef.current?.signal;
      if (!signal || !signedIn) return;
      if (profile.interests.length === 0) {
        callbacksRef.current.onNotify(
          "Cần ít nhất 1 chủ đề quan tâm để đồng bộ hồ sơ lên tài khoản.",
        );
        return;
      }
      try {
        const token = await callbacksRef.current.getAccessToken();
        if (!token || signal.aborted) return;
        await putMyProfile(token, {
          id: profile.id,
          name: profile.name,
          interests: profile.interests,
          excluded_topics: profile.excludes,
          description: profile.desc,
          filters: profile.filters,
        }, signal);
        if (!signal.aborted) setSyncError(null);
      } catch (error: unknown) {
        if (!signal.aborted && !isAbortError(error)) {
          const message = formatAccountError(error, "Không thể đồng bộ hồ sơ lên máy chủ.");
          setSyncError(message);
          callbacksRef.current.onNotify(message);
        }
      }
    },
    [signedIn],
  );

  const syncSourceUpsert = useCallback(
    async (source: FollowedSource, enabled: boolean): Promise<boolean> => {
      if (!signedIn) return true;
      const signal = scopeRef.current?.signal;
      if (!signal) return false;
      try {
        const token = await callbacksRef.current.getAccessToken();
        if (!token || signal.aborted) return false;
        const saved = await createMySource(token, {
          kind: source.kind,
          locator: source.locator,
          name: source.name,
          enabled,
          ...(source.retentionHours ? { retention_hours: source.retentionHours } : {}),
        }, signal);
        if (signal.aborted) return false;
        callbacksRef.current.onSourceServerIdLinked(source.id, saved);
        setSyncError(null);
        return true;
      } catch (error: unknown) {
        if (!signal.aborted && !isAbortError(error)) {
          const message = formatAccountError(error, "Không thể lưu nguồn tin lên tài khoản.");
          setSyncError(message);
          callbacksRef.current.onNotify(message);
        }
        return false;
      }
    },
    [signedIn],
  );

  const syncSourceDelete = useCallback(
    async (source: FollowedSource): Promise<boolean> => {
      if (!signedIn || !source.serverId) return true;
      const signal = scopeRef.current?.signal;
      if (!signal) return false;
      try {
        const token = await callbacksRef.current.getAccessToken();
        if (!token || signal.aborted) return false;
        await deleteMySource(token, source.serverId, signal);
        if (signal.aborted) return false;
        setSyncError(null);
        return true;
      } catch (error: unknown) {
        if (!signal.aborted && !isAbortError(error)) {
          const message = formatAccountError(error, "Không thể xóa nguồn tin trên máy chủ.");
          setSyncError(message);
          callbacksRef.current.onNotify(message);
        }
        return false;
      }
    },
    [signedIn],
  );

  return {
    profileLoad,
    syncing,
    syncError,
    serverRuns,
    nextCursor,
    loadingRuns,
    loadingMoreRuns,
    runsError,
    restoringRunId,
    refreshAll,
    refreshRuns,
    loadMoreRuns,
    openServerRun,
    syncProfile,
    syncSourceUpsert,
    syncSourceDelete,
  };
}
