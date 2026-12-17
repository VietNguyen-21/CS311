import { Clock, RotateCcw, X } from "lucide-react";
import { useState } from "react";
import { formatDateTime, formatDurationMs } from "../lib/messages.ts";
import type { SessionRunRecord, UserProfile } from "../lib/presets.ts";
import { SlidingTabs } from "./SlidingTabs.tsx";

type ProfileSubTab = "profiles" | "history";

interface ProfileHistoryViewProps {
  profiles: readonly UserProfile[];
  activeProfileId: string;
  history: readonly SessionRunRecord[];
  onSelectProfile: (profileId: string) => void;
  onUpdateProfile: (profileId: string, updater: (prev: UserProfile) => UserProfile) => void;
  onRestoreHistoryRun: (record: SessionRunRecord) => void;
  onNotify: (message: string) => void;
}

export function ProfileHistoryView({
  profiles,
  activeProfileId,
  history,
  onSelectProfile,
  onUpdateProfile,
  onRestoreHistoryRun,
  onNotify,
}: ProfileHistoryViewProps) {
  const [subTab, setSubTab] = useState<ProfileSubTab>("profiles");
  const [interestInputs, setInterestInputs] = useState<Record<string, string>>({});
  const [excludeInputs, setExcludeInputs] = useState<Record<string, string>>({});

  const addInterest = (profileId: string) => {
    const val = (interestInputs[profileId] ?? "").trim();
    if (!val) return;
    if (val.length > 100) {
      onNotify("Chủ đề quan tâm không vượt quá 100 ký tự.");
      return;
    }
    onUpdateProfile(profileId, (prev) => {
      if (prev.interests.includes(val) || prev.interests.length >= 30) return prev;
      return { ...prev, interests: [...prev.interests, val] };
    });
    setInterestInputs((prev) => ({ ...prev, [profileId]: "" }));
    onNotify(`Đã thêm chủ đề “${val}” vào hồ sơ.`);
  };

  const addExclude = (profileId: string) => {
    const val = (excludeInputs[profileId] ?? "").trim();
    if (!val) return;
    if (val.length > 100) {
      onNotify("Từ khóa loại trừ không vượt quá 100 ký tự.");
      return;
    }
    onUpdateProfile(profileId, (prev) => {
      if (prev.excludes.includes(val) || prev.excludes.length >= 30) return prev;
      return { ...prev, excludes: [...prev.excludes, val] };
    });
    setExcludeInputs((prev) => ({ ...prev, [profileId]: "" }));
    onNotify(`Đã thêm loại trừ “${val}” vào hồ sơ.`);
  };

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
              label: `Lịch sử phiên (${history.length})`,
              testId: "profile-tab-history",
            },
          ]}
        />
      </div>

      {subTab === "profiles" ? (
        <div className="profile-cards" data-testid="profile-cards-grid">
          {profiles.map((prof) => {
            const isActive = prof.id === activeProfileId;
            return (
              <article
                key={prof.id}
                className={`glass-surface profile-card${isActive ? " is-active" : ""}`}
                data-testid={`profile-card-${prof.id}`}
              >
                <div className="article-meta-row">
                  <h2 className="source-doc-title">{prof.name}</h2>
                  {isActive ? (
                    <span className="meta-badge verified">Đang kích hoạt</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        onSelectProfile(prof.id);
                        onNotify(`Đã chuyển sang hồ sơ “${prof.name}”.`);
                      }}
                    >
                      Chọn hồ sơ này
                    </button>
                  )}
                </div>

                <p className="feed-desc">{prof.desc}</p>

                <div className="field-label">Từ khóa quan tâm ({prof.interests.length}/30)</div>
                <div className="source-tag-group">
                  {prof.interests.map((tag) => (
                    <span key={`${prof.id}-i-${tag}`} className="topic-chip wrap-anywhere">
                      <span>{tag}</span>
                      <button
                        type="button"
                        className="topic-chip-remove"
                        aria-label={`Gỡ chủ đề ${tag}`}
                        onClick={() =>
                          onUpdateProfile(prof.id, (prev) => ({
                            ...prev,
                            interests: prev.interests.filter((item) => item !== tag),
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
                    value={interestInputs[prof.id] ?? ""}
                    onChange={(event) =>
                      setInterestInputs((prev) => ({
                        ...prev,
                        [prof.id]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addInterest(prof.id);
                      }
                    }}
                    placeholder="Thêm chủ đề quan tâm (VD: FastAPI)..."
                    aria-label={`Thêm chủ đề quan tâm cho ${prof.name}`}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => addInterest(prof.id)}
                  >
                    Thêm
                  </button>
                </div>

                <div className="field-label">Chủ đề loại trừ ({prof.excludes.length}/30)</div>
                <div className="source-tag-group">
                  {prof.excludes.map((tag) => (
                    <span key={`${prof.id}-e-${tag}`} className="topic-chip exclude wrap-anywhere">
                      <span>− {tag}</span>
                      <button
                        type="button"
                        className="topic-chip-remove"
                        aria-label={`Gỡ loại trừ ${tag}`}
                        onClick={() =>
                          onUpdateProfile(prof.id, (prev) => ({
                            ...prev,
                            excludes: prev.excludes.filter((item) => item !== tag),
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
                    value={excludeInputs[prof.id] ?? ""}
                    onChange={(event) =>
                      setExcludeInputs((prev) => ({
                        ...prev,
                        [prof.id]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addExclude(prof.id);
                      }
                    }}
                    placeholder="Thêm từ khóa loại trừ..."
                    aria-label={`Thêm từ khóa loại trừ cho ${prof.name}`}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => addExclude(prof.id)}
                  >
                    Thêm loại trừ
                  </button>
                </div>
              </article>
            );
          })}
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
