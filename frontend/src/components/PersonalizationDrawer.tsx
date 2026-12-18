import { ChevronRight, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { ContentKind, OutputLanguage } from "../api/types.ts";
import type { ServerSourceOption } from "../lib/discover.ts";
import { EXCLUDE_PRESETS, INTEREST_PRESETS } from "../lib/presets.ts";
import type { ProfileDetails } from "../lib/presets.ts";
import {
  EXCLUDE_LIMIT_MESSAGE,
  INTEREST_LIMIT_MESSAGE,
  PROFILE_SOURCE_LIMIT,
  PROFILE_TOPIC_LENGTH,
  PROFILE_TOPIC_LIMIT,
  SOURCE_LIMIT_MESSAGE,
  profileListIssue,
  profileRepairNotice,
} from "../lib/profileLimits.ts";
import { FilterChips } from "./FilterChips.tsx";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface PersonalizationApplyPayload {
  interests: string[];
  excludes: string[];
  sourceIds: string[];
  articleLanguages: string[];
  contentKinds: ContentKind[];
  outputLanguage: OutputLanguage;
  days: number;
}

interface PersonalizationDrawerProps {
  open: boolean;
  isSignedIn: boolean;
  activeProfile: ProfileDetails;
  saving: boolean;
  serverSources: readonly ServerSourceOption[];
  outputLanguage: OutputLanguage;
  days: number;
  returnFocusRef: RefObject<HTMLElement | null>;
  onApply: (payload: PersonalizationApplyPayload) => Promise<boolean>;
  onResetDefaults: () => Promise<boolean>;
  onOpenSourcesView: () => void;
  onClose: () => void;
}

function RemovableEntries({ entries, label, visible = () => true, onRemove }: {
  entries: readonly string[];
  label: string;
  visible?: (entry: string) => boolean;
  onRemove: (index: number) => void;
}) {
  if (!entries.some(visible)) return null;
  return (
    <div className="source-tag-group" role="group" aria-label={label}>
      {entries.map((entry, index) => visible(entry) && (
        <span key={`${index}-${entry}`} className="topic-chip wrap-anywhere">
          <span>{entry}</span>
          <button type="button" className="topic-chip-remove" aria-label={`Gỡ ${entry}`}
            onClick={() => onRemove(index)}>
            <X size={13} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  );
}

export function PersonalizationDrawer({
  open,
  isSignedIn,
  activeProfile,
  saving,
  serverSources,
  outputLanguage,
  days,
  returnFocusRef,
  onApply,
  onResetDefaults,
  onOpenSourcesView,
  onClose,
}: PersonalizationDrawerProps) {
  const [draftInterests, setDraftInterests] = useState<string[]>(activeProfile.interests);
  const [draftExcludes, setDraftExcludes] = useState<string[]>(activeProfile.excludes);
  const [draftSourceIds, setDraftSourceIds] = useState<string[]>(activeProfile.filters?.source_ids ?? []);
  const [draftArticleLanguages, setDraftArticleLanguages] = useState<string[]>(activeProfile.filters?.languages ?? []);
  const [draftContentKinds, setDraftContentKinds] = useState<ContentKind[]>(activeProfile.filters?.content_kinds ?? []);
  const [draftOutputLang, setDraftOutputLang] = useState<OutputLanguage>(outputLanguage);
  const [draftDays, setDraftDays] = useState<number>(days);
  const [interestInput, setInterestInput] = useState("");
  const [excludeInput, setExcludeInput] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const drawerRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open) {
      setDraftInterests([...activeProfile.interests]);
      setDraftExcludes([...activeProfile.excludes]);
      setDraftSourceIds(activeProfile.filters?.source_ids ?? []);
      setDraftArticleLanguages(activeProfile.filters?.languages ?? []);
      setDraftContentKinds(activeProfile.filters?.content_kinds ?? []);
      setDraftOutputLang(outputLanguage);
      setDraftDays(days);
      setInterestInput("");
      setExcludeInput("");
      setValidationError(null);
      requestAnimationFrame(() => closeBtnRef.current?.focus());
    } else if (wasOpenRef.current) {
      const opener = returnFocusRef.current;
      if (opener && opener.isConnected && !opener.closest("[inert]")) {
        opener.focus();
      }
    }
    wasOpenRef.current = open;
  }, [
    open,
    activeProfile.interests,
    activeProfile.excludes,
    activeProfile.filters,
    outputLanguage,
    days,
    returnFocusRef,
  ]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, saving]);

  if (!open) return null;

  const savedIssue = profileListIssue(activeProfile);
  const showSavedSourceId = (id: string) => Boolean(savedIssue) || !serverSources.some((src) => src.aliasIds.includes(id));
  const draftFilters = { source_ids: draftSourceIds, languages: draftArticleLanguages, content_kinds: draftContentKinds };

  const handleDrawerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const panel = drawerRef.current;
    if (!panel) return;
    const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (node) => node.tabIndex !== -1 && !node.closest("[inert]"),
    );
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (!active || active === first || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !panel.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const toggleInterest = (label: string) => {
    setValidationError(null);
    if (draftInterests.includes(label)) {
      setDraftInterests((prev) => prev.filter((item) => item !== label));
    } else if (draftInterests.length >= PROFILE_TOPIC_LIMIT) {
      setValidationError(INTEREST_LIMIT_MESSAGE);
    } else {
      setDraftInterests((prev) => [...prev, label]);
    }
  };

  const addCustomInterest = () => {
    const clean = interestInput.trim();
    if (!clean) return;
    if (draftInterests.includes(clean)) {
      setInterestInput("");
      return;
    }
    toggleInterest(clean);
    if (draftInterests.length < PROFILE_TOPIC_LIMIT) setInterestInput("");
  };

  const toggleExclude = (label: string) => {
    setValidationError(null);
    if (draftExcludes.includes(label)) {
      setDraftExcludes((prev) => prev.filter((item) => item !== label));
    } else if (draftExcludes.length >= PROFILE_TOPIC_LIMIT) {
      setValidationError(EXCLUDE_LIMIT_MESSAGE);
    } else {
      setDraftExcludes((prev) => [...prev, label]);
    }
  };

  const addCustomExclude = () => {
    const clean = excludeInput.trim();
    if (!clean) return;
    if (draftExcludes.includes(clean)) {
      setExcludeInput("");
      return;
    }
    toggleExclude(clean);
    if (draftExcludes.length < PROFILE_TOPIC_LIMIT) setExcludeInput("");
  };

  const toggleServerSource = ({ sourceId, aliasIds }: ServerSourceOption) => {
    setValidationError(null);
    if (draftSourceIds.some((id) => aliasIds.includes(id))) {
      setDraftSourceIds((prev) => prev.filter((id) => !aliasIds.includes(id)));
    } else if (draftSourceIds.length >= PROFILE_SOURCE_LIMIT) {
      setValidationError(SOURCE_LIMIT_MESSAGE);
    } else {
      setDraftSourceIds((prev) => [...prev, sourceId]);
    }
  };

  const handleApply = async () => {
    const issue = profileListIssue({ interests: draftInterests, excludes: draftExcludes, filters: draftFilters });
    setValidationError(issue);
    if (issue) return;
    const accepted = await onApply({
      interests: draftInterests,
      excludes: draftExcludes,
      sourceIds: draftSourceIds,
      articleLanguages: draftArticleLanguages,
      contentKinds: draftContentKinds,
      outputLanguage: draftOutputLang,
      days: draftDays,
    });
    if (accepted) onClose();
  };

  return (
    <>
      <div
        className="drawer-backdrop"
        data-testid="personalize-backdrop"
        aria-hidden="true"
        onClick={saving ? undefined : onClose}
      />

      <div
        ref={drawerRef}
        className="personalize-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="personalize-title"
        data-testid="personalize-drawer"
        onKeyDown={handleDrawerKeyDown}
      >
        <div className="drawer-header">
          <div>
            <h2 id="personalize-title" className="drawer-title">
              Tùy chỉnh Khám phá
            </h2>
            <p className="feed-domain" style={{ margin: "2px 0 0" }}>
              {isSignedIn
                ? "Đồng bộ theo tài khoản (/api/me/profile)"
                : "Lưu tạm trong RAM cho phiên hiện tại"}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="personalize-close-btn"
            aria-label="Đóng bảng tùy chỉnh"
            disabled={saving}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>

        <div className="drawer-body" inert={saving}>
          {savedIssue && <p className="status-banner error" role="status">{profileRepairNotice(savedIssue)}</p>}
          {/* Active Chips Summary (reusing FilterChips) */}
          <div className="drawer-section">
            <FilterChips
              interests={draftInterests}
              excludes={draftExcludes}
              onRemoveInterest={(index) => {
                setValidationError(null);
                setDraftInterests((prev) => prev.filter((_, i) => i !== index));
              }}
              onRemoveExclude={(index) => {
                setValidationError(null);
                setDraftExcludes((prev) => prev.filter((_, i) => i !== index));
              }}
            >
              <span className="field-label">Thẻ đang áp dụng</span>
            </FilterChips>
          </div>

          {/* 1. Interests */}
          <section className="drawer-section" aria-label="Chủ đề quan tâm">
            <div className="drawer-section-head">
              <h3 className="drawer-section-title">Chủ đề quan tâm</h3>
              <span className="feed-domain">{draftInterests.length}/{PROFILE_TOPIC_LIMIT}</span>
            </div>

            <div className="preset-pills-grid">
              {INTEREST_PRESETS.map((preset) => {
                const checked = draftInterests.includes(preset.label);
                return (
                  <button
                    key={preset.label}
                    type="button"
                    className={`preset-check-pill${checked ? " checked" : ""}`}
                    data-testid={`personalize-interest-${preset.label}`}
                    aria-pressed={checked}
                    onClick={() => toggleInterest(preset.label)}
                  >
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="add-chip-row">
              <input
                type="text"
                className="glass-input"
                data-testid="personalize-interest-input"
                value={interestInput}
                maxLength={PROFILE_TOPIC_LENGTH}
                onChange={(event) => setInterestInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addCustomInterest();
                  }
                }}
                placeholder="Thêm chủ đề..."
                aria-label="Thêm chủ đề quan tâm"
              />
              <button
                type="button"
                className="btn btn-sm"
                data-testid="personalize-interest-add-btn"
                onClick={addCustomInterest}
              >
                Thêm
              </button>
            </div>

          </section>

          {/* 2. Excluded topics */}
          <section className="drawer-section" aria-label="Chủ đề loại trừ">
            <div className="drawer-section-head">
              <h3 className="drawer-section-title">Chủ đề loại trừ</h3>
              <span className="feed-domain">{draftExcludes.length}/{PROFILE_TOPIC_LIMIT}</span>
            </div>

            <div className="preset-pills-grid">
              {EXCLUDE_PRESETS.map((preset) => {
                const checked = draftExcludes.includes(preset.label);
                return (
                  <button
                    key={preset.label}
                    type="button"
                    className={`preset-check-pill exclude-opt${checked ? " checked" : ""}`}
                    data-testid={`personalize-exclude-${preset.label}`}
                    aria-pressed={checked}
                    onClick={() => toggleExclude(preset.label)}
                  >
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="add-chip-row">
              <input
                type="text"
                className="glass-input"
                data-testid="personalize-exclude-input"
                value={excludeInput}
                maxLength={PROFILE_TOPIC_LENGTH}
                onChange={(event) => setExcludeInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addCustomExclude();
                  }
                }}
                placeholder="Thêm từ khóa loại trừ..."
                aria-label="Thêm chủ đề loại trừ"
              />
              <button
                type="button"
                className="btn btn-sm"
                data-testid="personalize-exclude-add-btn"
                onClick={addCustomExclude}
              >
                Thêm
              </button>
            </div>
          </section>

          {/* 3. Server-resolved followable sources (B1) */}
          <section className="drawer-section" aria-label="Nguồn tin theo dõi">
            <div className="drawer-section-head">
              <h3 className="drawer-section-title">Nguồn tin theo dõi</h3>
              <span className="feed-domain">
                {draftSourceIds.length === 0 ? "Tất cả nguồn" : `${draftSourceIds.length}/${PROFILE_SOURCE_LIMIT} nguồn`}
              </span>
            </div>

            {serverSources.length === 0 ? (
              <p className="feed-desc" style={{ margin: 0 }} data-testid="personalize-sources-empty">
                Chưa tải được danh mục nguồn từ máy chủ. Các nguồn đã chọn vẫn được giữ.
              </p>
            ) : (
              <div className="drawer-source-list" data-testid="personalize-sources-list">
                {serverSources.map((src) => {
                  const checked = src.aliasIds.some((id) => draftSourceIds.includes(id));
                  return (
                    <label
                      key={src.sourceId}
                      className={`drawer-source-item${checked ? " checked" : ""}`}
                      data-testid={`personalize-source-${src.sourceId}`}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                        <input
                          type="checkbox"
                          className="discover-checkbox"
                          checked={checked}
                          onChange={() => toggleServerSource(src)}
                        />
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: "block", fontWeight: 600, fontSize: "13px" }}>
                            {src.name}
                          </span>
                          <span className="feed-domain" translate="no">
                            {src.kind} · {src.locator}
                          </span>
                        </span>
                      </span>
                      {src.liveCount !== null && (
                        <span className="meta-badge ttl">{src.liveCount} bài</span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}

            <RemovableEntries entries={draftSourceIds} visible={showSavedSourceId} label="Mã nguồn đã lưu"
              onRemove={(index) => {
                setValidationError(null);
                setDraftSourceIds((prev) => prev.filter((_, i) => i !== index));
              }}
            />

            <p className="feed-domain" style={{ margin: 0 }}>
              Nguồn tin tùy chỉnh chỉ hiển thị bài viết trong Khám phá sau khi được thu thập vào kho
              dữ liệu.
            </p>

            <div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-testid="personalize-manage-sources-btn"
                onClick={() => {
                  onClose();
                  onOpenSourcesView();
                }}
              >
                <span>Quản lý toàn bộ kho nguồn</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </section>

          {/* 4. Two Separate Language Controls + Time Horizon */}
          <section className="drawer-section" aria-label="Ngôn ngữ bài viết">
            <h3 className="drawer-section-title">Ngôn ngữ bài viết</h3>
            {draftArticleLanguages.length > 0 && (
              <div data-testid="article-lang-selection">
                <RemovableEntries entries={draftArticleLanguages} label="Ngôn ngữ đã lưu"
                  onRemove={(index) => {
                    setValidationError(null);
                    setDraftArticleLanguages((prev) => prev.filter((_, i) => i !== index));
                  }}
                />
              </div>
            )}
            <div className="drawer-segmented" role="group" aria-label="Lọc ngôn ngữ bài viết trong kho">
              {(
                [
                  { id: "", label: "Tất cả", testId: "article-lang-all" },
                  { id: "vi", label: "Tiếng Việt", testId: "article-lang-vi" },
                  { id: "en", label: "Tiếng Anh", testId: "article-lang-en" },
                ] as const
              ).map((opt) => {
                const pressed = opt.id ? draftArticleLanguages.includes(opt.id) : draftArticleLanguages.length === 0;
                return (
                  <button
                    key={opt.testId}
                    type="button"
                    className={`drawer-seg-btn${pressed ? " active" : ""}`}
                    data-testid={opt.testId}
                    aria-pressed={pressed}
                    onClick={() => {
                      setValidationError(null);
                      setDraftArticleLanguages(opt.id ? [opt.id] : []);
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

          {draftContentKinds.length > 0 && (
            <section className="drawer-section" aria-label="Loại nội dung">
              <h3 className="drawer-section-title">Loại nội dung</h3>
              <RemovableEntries entries={draftContentKinds} label="Loại nội dung đã lưu"
                onRemove={(index) => {
                  setValidationError(null);
                  setDraftContentKinds((prev) => prev.filter((_, i) => i !== index));
                }}
              />
            </section>
          )}

          <section className="drawer-section" aria-label="Ngôn ngữ tóm tắt và kiểm chứng">
            <h3 className="drawer-section-title">Ngôn ngữ tóm tắt &amp; kiểm chứng</h3>
            <div className="drawer-segmented" role="group" aria-label="Ngôn ngữ đầu ra khi kiểm chứng">
              {(
                [
                  { id: "vi", label: "Tiếng Việt", testId: "output-lang-vi" },
                  { id: "en", label: "Tiếng Anh", testId: "output-lang-en" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.testId}
                  type="button"
                  className={`drawer-seg-btn${draftOutputLang === opt.id ? " active" : ""}`}
                  data-testid={opt.testId}
                  aria-pressed={draftOutputLang === opt.id}
                  onClick={() => setDraftOutputLang(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>

          <section className="drawer-section" aria-label="Khung thời gian">
            <h3 className="drawer-section-title">Khung thời gian</h3>
            <div className="drawer-segmented" role="group" aria-label="Chọn khung thời gian lọc">
              {(
                [
                  { value: 1, label: "24 giờ", testId: "horizon-days-1" },
                  { value: 7, label: "7 ngày", testId: "horizon-days-7" },
                  { value: 30, label: "30 ngày", testId: "horizon-days-30" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.testId}
                  type="button"
                  className={`drawer-seg-btn${draftDays === opt.value ? " active" : ""}`}
                  data-testid={opt.testId}
                  aria-pressed={draftDays === opt.value}
                  onClick={() => setDraftDays(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>
        </div>

        {validationError && (
          <p role="alert" data-testid="personalize-validation-error" className="probe-result err">
            {validationError}
          </p>
        )}
        <div className="drawer-footer">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="personalize-reset-btn"
            disabled={saving}
            onClick={async () => { if (await onResetDefaults()) onClose(); }}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>Khôi phục mặc định</span>
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="personalize-apply-btn"
            disabled={saving}
            onClick={handleApply}
          >
            Áp dụng
          </button>
        </div>
      </div>
    </>
  );
}
