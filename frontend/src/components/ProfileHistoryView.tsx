import { AlertCircle, Clock, Cloud, Loader2, RefreshCw, RotateCcw, X } from "lucide-react";
import { useState } from "react";
import type { RunSummary } from "../api/types.ts";
import { DEFAULT_DISCOVER_PROFILE, DEFAULT_PROFILE_SELECTION, profileSelectionKey } from "../lib/discover.ts";
import type { ProfileSelection } from "../lib/discover.ts";
import { formatDateTime, formatDurationMs } from "../lib/messages.ts";
import type { ProfileDetails, SessionRunRecord, UserProfile } from "../lib/presets.ts";
import { PROFILE_TOPIC_LENGTH, PROFILE_TOPIC_LIMIT, profileListIssue, profileRepairNotice } from "../lib/profileLimits.ts";
import { SlidingTabs } from "./SlidingTabs.tsx";

type ProfileSubTab = "profiles" | "history";

interface ProfileHistoryViewProps {
  profiles: readonly UserProfile[];
  activeSelection: ProfileSelection;
  profileReady: boolean;
  history: readonly SessionRunRecord[];
  isSignedIn?: boolean;
  syncing?: boolean;
  syncError?: string | null;
  serverRuns?: readonly RunSummary[];
  nextCursor?: string | null;
  loadingRuns?: boolean;
  loadingMoreRuns?: boolean;
  runsError?: string | null;
  restoringRunId?: string | null;
  onRetrySync?: () => void;
  onRefreshRuns?: () => void;
  onLoadMoreRuns?: () => void;
  onRestoreServerRun?: (runId: string) => void;
  onSelectProfile: (selection: ProfileSelection) => void;
  onRepairProfile: (selection: ProfileSelection, trigger: HTMLElement) => void;
  onUpdateProfile: (selection: ProfileSelection, updater: (prev: ProfileDetails) => ProfileDetails) => Promise<boolean>;
  onRestoreHistoryRun: (record: SessionRunRecord) => void;
  onNotify: (message: string) => void;
}

const RUN_STATUS_LABELS: Record<string, { label: string; badgeClass: string }> = {
  completed: { label: "Hoàn tất", badgeClass: "meta-badge verified" },
  running: { label: "Đang xử lý", badgeClass: "meta-badge ttl" },
  cancelled: { label: "Đã hủy", badgeClass: "meta-badge warning" },
  failed: { label: "Thất bại", badgeClass: "meta-badge contradicted" },
};

export function ProfileHistoryView({
  profiles,
  activeSelection,
  profileReady,
  history,
  isSignedIn = false,
  syncing = false,
  syncError = null,
  serverRuns = [],
  nextCursor = null,
  loadingRuns = false,
  loadingMoreRuns = false,
  runsError = null,
  restoringRunId = null,
  onRetrySync,
  onRefreshRuns,
  onLoadMoreRuns,
  onRestoreServerRun,
  onSelectProfile,
  onRepairProfile,
  onUpdateProfile,
  onRestoreHistoryRun,
  onNotify,
}: ProfileHistoryViewProps) {
  const [subTab, setSubTab] = useState<ProfileSubTab>("profiles");
  const [interestInputs, setInterestInputs] = useState<Record<string, string>>({});
  const [excludeInputs, setExcludeInputs] = useState<Record<string, string>>({});

  const addInterest = async (selection: ProfileSelection) => {
    const key = profileSelectionKey(selection);
    const val = (interestInputs[key] ?? "").trim();
    if (!val || !profileReady) return;
    if (Array.from(val).length > PROFILE_TOPIC_LENGTH) {
      onNotify(`Chủ đề quan tâm không vượt quá ${PROFILE_TOPIC_LENGTH} ký tự.`);
      return;
    }
    const accepted = await onUpdateProfile(selection, (prev) => {
      if (prev.interests.includes(val)) return prev;
      return { ...prev, interests: [...prev.interests, val] };
    });
    if (!accepted) return;
    setInterestInputs((prev) => ({ ...prev, [key]: "" }));
    onNotify(`Đã thêm chủ đề “${val}” vào hồ sơ.`);
  };

  const addExclude = async (selection: ProfileSelection) => {
    const key = profileSelectionKey(selection);
    const val = (excludeInputs[key] ?? "").trim();
    if (!val || !profileReady) return;
    if (Array.from(val).length > PROFILE_TOPIC_LENGTH) {
      onNotify(`Từ khóa loại trừ không vượt quá ${PROFILE_TOPIC_LENGTH} ký tự.`);
      return;
    }
    const accepted = await onUpdateProfile(selection, (prev) => {
      if (prev.excludes.includes(val)) return prev;
      return { ...prev, excludes: [...prev.excludes, val] };
    });
    if (!accepted) return;
    setExcludeInputs((prev) => ({ ...prev, [key]: "" }));
    onNotify(`Đã thêm loại trừ “${val}” vào hồ sơ.`);
  };

  const historyTabLabel = isSignedIn
    ? `Lịch sử phiên (${serverRuns.length}${nextCursor ? "+" : ""})`
    : `Lịch sử phiên (${history.length})`;
  const activeKey = profileSelectionKey(activeSelection);
  const cards = [
    { profile: DEFAULT_DISCOVER_PROFILE, selection: DEFAULT_PROFILE_SELECTION },
    ...profiles.map((profile) => ({ profile, selection: { kind: "saved" as const, id: profile.id } })),
  ];

  return (
    <section
      className="view-section"
      data-testid="profile-history-view"
      aria-label="Quản lý hồ sơ quan tâm và lịch sử phiên"
    >
      <div className="digest-toolbar">
        <SlidingTabs<ProfileSubTab>
          ariaLabel="Chuyển giữa Hồ sơ quan tâm và Lịch sử phiên"
          testId="profile-sub-tabs"
          value={subTab}
          onChange={setSubTab}
          items={[
            { id: "profiles", label: "Hồ sơ quan tâm", testId: "profile-tab-profiles" },
            {
              id: "history",
              label: historyTabLabel,
              testId: "profile-tab-history",
            },
          ]}
        />

        {isSignedIn && (
          <div className="source-tag-group">
            <span className="meta-badge verified" data-testid="profile-sync-badge">
              {syncing ? (
                <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Cloud size={13} aria-hidden="true" />
              )}
              <span>{syncing ? "Đang đồng bộ tài khoản…" : "Đồng bộ tài khoản"}</span>
            </span>
            {subTab === "history" && onRefreshRuns && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-testid="history-refresh-btn"
                disabled={loadingRuns}
                onClick={onRefreshRuns}
              >
                <RefreshCw size={14} aria-hidden="true" />
                <span>Làm mới</span>
              </button>
            )}
          </div>
        )}
      </div>

      {isSignedIn && syncError && subTab === "profiles" && (
        <div role="alert" data-testid="profile-sync-error" className="status-banner error">
          <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div style={{ flex: 1 }}>
            <strong>Lỗi đồng bộ hồ sơ</strong>
            <p style={{ margin: "2px 0 0" }}>{syncError}</p>
          </div>
          {onRetrySync && (
            <button type="button" className="btn btn-sm" onClick={onRetrySync}>
              Thử lại
            </button>
          )}
        </div>
      )}

      {subTab === "profiles" ? (
        <div className="profile-cards" data-testid="profile-cards-grid">
          {cards.map(({ profile: prof, selection }) => {
            const key = profileSelectionKey(selection);
            const isActive = key === activeKey;
            const issue = profileListIssue(prof);
            return (
              <article
                key={key}
                className={`glass-surface profile-card${isActive ? " is-active" : ""}`}
                data-testid={selection.kind === "default" ? "discover-default-profile-card" : `profile-card-${selection.id}`}
              >
                <div className="article-meta-row">
                  <h2 className="source-doc-title">{prof.name}</h2>
                  {isActive ? (
                    <span className="meta-badge verified">Đang kích hoạt</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={!profileReady}
                      onClick={() => {
                        onSelectProfile(selection);
                        onNotify(`Đã chuyển sang hồ sơ “${prof.name}”.`);
                      }}
                    >
                      Chọn hồ sơ này
                    </button>
                  )}
                </div>

                <p className="feed-desc">{prof.desc || "Hồ sơ này chưa có mô tả."}</p>

                {issue && (
                  <div className="status-banner error" role="status">
                    <div>
                      <p>{profileRepairNotice(issue)}</p>
                      <p className="wrap-anywhere">Mã nguồn đã lưu: {prof.filters?.source_ids.join(", ") || "Tất cả"}</p>
                      <p className="wrap-anywhere">Ngôn ngữ đã lưu: {prof.filters?.languages.join(", ") || "Tất cả"}</p>
                      <p className="wrap-anywhere">Loại nội dung đã lưu: {prof.filters?.content_kinds.join(", ") || "Tất cả"}</p>
                      <button type="button" className="btn btn-sm" disabled={!profileReady}
                        onClick={(event) => onRepairProfile(selection, event.currentTarget)}>
                        Chỉnh sửa bộ lọc
                      </button>
                    </div>
                  </div>
                )}

                <div className="field-label">Từ khóa quan tâm ({prof.interests.length}/{PROFILE_TOPIC_LIMIT})</div>
                <div className="source-tag-group">
                  {prof.interests.map((tag, index) => (
                    <span key={`${index}-${tag}`} className="topic-chip wrap-anywhere">
                      <span>{tag}</span>
                      <button
                        type="button"
                        className="topic-chip-remove"
                        aria-label={`Gỡ chủ đề ${tag}`}
                          disabled={!profileReady}
                        onClick={() =>
                          onUpdateProfile(selection, (prev) => ({
                            ...prev,
                            interests: prev.interests.filter((_, i) => i !== index),
                          }))
                        }
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="add-chip-row">
                  <input
                    type="text"
                    className="glass-input"
                    value={interestInputs[key] ?? ""}
                    onChange={(event) =>
                      setInterestInputs((prev) => ({
                        ...prev,
                        [key]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addInterest(selection);
                      }
                    }}
                    placeholder="Thêm chủ đề quan tâm (VD: FastAPI)..."
                    aria-label={`Thêm chủ đề quan tâm cho ${prof.name}`}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!profileReady}
                    onClick={() => addInterest(selection)}
                  >
                    Thêm
                  </button>
                </div>

                <div className="field-label">Chủ đề loại trừ ({prof.excludes.length}/{PROFILE_TOPIC_LIMIT})</div>
                <div className="source-tag-group">
                  {prof.excludes.map((tag, index) => (
                    <span key={`${index}-${tag}`} className="topic-chip exclude wrap-anywhere">
                      <span>− {tag}</span>
                      <button
                        type="button"
                        className="topic-chip-remove"
                        aria-label={`Gỡ loại trừ ${tag}`}
                          disabled={!profileReady}
                        onClick={() =>
                          onUpdateProfile(selection, (prev) => ({
                            ...prev,
                            excludes: prev.excludes.filter((_, i) => i !== index),
                          }))
                        }
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="add-chip-row">
                  <input
                    type="text"
                    className="glass-input"
                    value={excludeInputs[key] ?? ""}
                    onChange={(event) =>
                      setExcludeInputs((prev) => ({
                        ...prev,
                        [key]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addExclude(selection);
                      }
                    }}
                    placeholder="Thêm từ khóa loại trừ..."
                    aria-label={`Thêm từ khóa loại trừ cho ${prof.name}`}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!profileReady}
                    onClick={() => addExclude(selection)}
                  >
                    Thêm loại trừ
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : isSignedIn ? (
        <div className="history-list" data-testid="server-history-list">
          {runsError && (
            <div role="alert" data-testid="server-history-error" className="status-banner error">
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
              <div style={{ flex: 1 }}>
                <strong>Không thể tải lịch sử phiên</strong>
                <p style={{ margin: "2px 0 0" }}>{runsError}</p>
              </div>
              {onRefreshRuns && (
                <button type="button" className="btn btn-sm" onClick={onRefreshRuns}>
                  Thử lại
                </button>
              )}
            </div>
          )}

          {loadingRuns && serverRuns.length === 0 ? (
            <div className="glass-surface article-card" data-testid="server-history-loading">
              <div className="source-tag-group">
                <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                <span className="feed-desc" style={{ margin: 0 }}>
                  Đang tải lịch sử bản tin đã lưu từ tài khoản…
                </span>
              </div>
            </div>
          ) : serverRuns.length === 0 ? (
            <div className="glass-surface article-card" data-testid="server-history-empty">
              <div className="source-tag-group">
                <span className="meta-badge verified">
                  <Cloud size={13} aria-hidden="true" />
                  <span>Lưu trên tài khoản của bạn</span>
                </span>
              </div>
              <h2 className="article-headline">Chưa có bản tin nào được lưu</h2>
              <p className="feed-desc">
                Mỗi lần tổng hợp bản tin hoàn tất khi đang đăng nhập sẽ tự động được lưu theo tài
                khoản để bạn mở lại đối chiếu câu nguồn hoặc xuất Markdown/JSON bất cứ lúc nào.
              </p>
            </div>
          ) : (
            <>
              {serverRuns.map((run) => {
                const statusMeta = RUN_STATUS_LABELS[run.status] ?? {
                  label: run.status,
                  badgeClass: "meta-badge",
                };
                const isRestoring = restoringRunId === run.run_id;
                return (
                  <article
                    key={run.run_id}
                    className="glass-surface history-row"
                    data-testid={`server-history-item-${run.run_id}`}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="source-tag-group" style={{ marginBottom: "4px" }}>
                        <span className={statusMeta.badgeClass}>{statusMeta.label}</span>
                        <span className="feed-domain">{formatDateTime(run.created_at)}</span>
                      </div>
                      <div
                        className="wrap-anywhere"
                        style={{
                          fontFamily: "var(--font-mono)",
                          fontWeight: 600,
                          fontSize: "14px",
                          marginTop: "2px",
                        }}
                        translate="no"
                      >
                        {run.run_id}
                      </div>
                      <div className="feed-desc">
                        {run.supported_count} nhận định đã xác minh · {run.contradicted_count} mâu
                        thuẫn bị chặn
                      </div>
                    </div>

                    {run.status === "completed" && onRestoreServerRun && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid={`server-history-restore-${run.run_id}`}
                        disabled={restoringRunId !== null}
                        onClick={() => onRestoreServerRun(run.run_id)}
                      >
                        {isRestoring ? (
                          <Loader2
                            size={14}
                            className="animate-spin motion-reduce:animate-none"
                            aria-hidden="true"
                          />
                        ) : (
                          <RotateCcw size={14} aria-hidden="true" />
                        )}
                        <span>{isRestoring ? "Đang mở…" : "Mở lại bản tin"}</span>
                      </button>
                    )}
                  </article>
                );
              })}

              {nextCursor && onLoadMoreRuns && (
                <div style={{ display: "flex", justifyContent: "center" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="server-history-load-more"
                    disabled={loadingMoreRuns}
                    onClick={onLoadMoreRuns}
                  >
                    {loadingMoreRuns ? (
                      <Loader2
                        size={14}
                        className="animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    ) : null}
                    <span>{loadingMoreRuns ? "Đang tải thêm…" : "Tải thêm phiên cũ hơn"}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="history-list" data-testid="session-history-list">
          {history.length === 0 ? (
            <div className="glass-surface article-card" data-testid="session-history-empty">
              <div className="source-tag-group">
                <span className="meta-badge">
                  <Clock size={13} aria-hidden="true" />
                  <span>Chỉ lưu trong RAM của tab hiện tại</span>
                </span>
              </div>
              <h2 className="article-headline">Chưa có bản tin nào trong lịch sử phiên</h2>
              <p className="feed-desc">
                Mỗi lần tổng hợp bản tin hoàn tất sẽ được lưu tạm tại đây để bạn mở lại đối chiếu
                nhanh trong phiên làm việc hiện tại (chỉ lưu trong RAM, không ghi vào bộ nhớ trình
                duyệt hay cookie).
              </p>
            </div>
          ) : (
            history.map((record) => (
              <article
                key={record.id}
                className="glass-surface history-row"
                data-testid={`history-item-${record.runId}`}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="feed-domain">
                    {formatDateTime(record.createdAt)} · {record.days} ngày ·{" "}
                    {record.engineLabel || (record.runMode === "byok" ? "BYOK" : "AI Máy chủ (Mặc định)")} ·{" "}
                    {formatDurationMs(record.durationMs)}
                  </div>
                  <div
                    className="wrap-anywhere"
                    style={{ fontWeight: 600, fontSize: "15px", marginTop: "3px" }}
                  >
                    {record.profileName} ({record.runId})
                  </div>
                  <div className="feed-desc">
                    {record.itemCount} bài nguồn · {record.supportedCount} nhận định đã xác minh ·{" "}
                    {record.contradictedCount} mâu thuẫn bị chặn
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid={`history-restore-${record.runId}`}
                  onClick={() => onRestoreHistoryRun(record)}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  <span>Mở lại bản tin</span>
                </button>
              </article>
            ))
          )}
        </div>
      )}
    </section>
  );
}
