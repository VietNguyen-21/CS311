import { ChevronRight, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import type { OutputLanguage } from "../api/types.ts";
import type { ServerSourceOption } from "../lib/discover.ts";
import { EXCLUDE_PRESETS, INTEREST_PRESETS } from "../lib/presets.ts";
import type { ProfileDetails } from "../lib/presets.ts";
import { FilterChips } from "./FilterChips.tsx";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface PersonalizationApplyPayload {
  interests: string[];
  excludes: string[];
  sourceIds: string[];
  articleLanguages: string[];
  outputLanguage: OutputLanguage;
  days: number;
}

interface PersonalizationDrawerProps {
  open: boolean;
  isSignedIn: boolean;
  activeProfile: ProfileDetails;
  serverSources: readonly ServerSourceOption[];
  outputLanguage: OutputLanguage;
  days: number;
  returnFocusRef: RefObject<HTMLElement | null>;
  onApply: (payload: PersonalizationApplyPayload) => boolean;
  onResetDefaults: () => boolean;
  onOpenSourcesView: () => void;
  onClose: () => void;
  onNotify: (message: string) => void;
}

export function PersonalizationDrawer({
  open,
  isSignedIn,
  activeProfile,
  serverSources,
  outputLanguage,
  days,
  returnFocusRef,
  onApply,
  onResetDefaults,
  onOpenSourcesView,
  onClose,
  onNotify,
}: PersonalizationDrawerProps) {
  const [draftInterests, setDraftInterests] = useState<string[]>(activeProfile.interests);
  const [draftExcludes, setDraftExcludes] = useState<string[]>(activeProfile.excludes);
  const [draftSourceIds, setDraftSourceIds] = useState<string[]>(activeProfile.filters?.source_ids ?? []);
  const [draftArticleLanguages, setDraftArticleLanguages] = useState<string[]>(activeProfile.filters?.languages ?? []);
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
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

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
    setDraftInterests((prev) => {
      if (prev.includes(label)) {
        return prev.filter((item) => item !== label);
      }
      if (prev.length >= 30) {
        onNotify("Tối đa 30 chủ đề quan tâm.");
        return prev;
      }
      return [...prev, label];
    });
  };

  const addCustomInterest = () => {
    const clean = interestInput.trim();
    if (!clean) return;
    if (clean.length > 100) {
      onNotify("Chủ đề quan tâm không vượt quá 100 ký tự.");
      return;
    }
    if (draftInterests.includes(clean)) {
      setInterestInput("");
      return;
    }
    if (draftInterests.length >= 30) {
      onNotify("Tối đa 30 chủ đề quan tâm.");
      return;
    }
    setValidationError(null);
    setDraftInterests((prev) => [...prev, clean]);
    setInterestInput("");
  };

  const toggleExclude = (label: string) => {
    setDraftExcludes((prev) => {
      if (prev.includes(label)) {
        return prev.filter((item) => item !== label);
      }
      if (prev.length >= 30) {
        onNotify("Tối đa 30 chủ đề loại trừ.");
        return prev;
      }
      return [...prev, label];
    });
  };

  const addCustomExclude = () => {
    const clean = excludeInput.trim();
    if (!clean) return;
    if (clean.length > 100) {
      onNotify("Chủ đề loại trừ không vượt quá 100 ký tự.");
      return;
    }
    if (draftExcludes.includes(clean)) {
      setExcludeInput("");
      return;
    }
    if (draftExcludes.length >= 30) {
      onNotify("Tối đa 30 chủ đề loại trừ.");
      return;
    }
    setDraftExcludes((prev) => [...prev, clean]);
    setExcludeInput("");
  };

  const toggleServerSource = ({ sourceId, aliasIds }: ServerSourceOption) => {
    setDraftSourceIds((prev) =>
      prev.some((id) => aliasIds.includes(id)) ? prev.filter((id) => !aliasIds.includes(id)) : [...prev, sourceId],
    );
  };

  const handleApply = () => {
    if (draftInterests.length === 0) {
      setValidationError("Cần chọn ít nhất 1 chủ đề quan tâm để lưu hồ sơ.");
      return;
    }
    setValidationError(null);
    const accepted = onApply({
      interests: draftInterests,
      excludes: draftExcludes,
      sourceIds: draftSourceIds,
      articleLanguages: draftArticleLanguages,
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
        onClick={onClose}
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
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>

        <div className="drawer-body">
          {/* Active Chips Summary (reusing FilterChips) */}
          <div className="drawer-section">
            <FilterChips
              interests={draftInterests}
              excludes={draftExcludes}
              onRemoveInterest={(tag) => toggleInterest(tag)}
              onRemoveExclude={(tag) => toggleExclude(tag)}
            >
              <span className="field-label">Thẻ đang áp dụng</span>
            </FilterChips>
          </div>

          {/* 1. Interests */}
          <section className="drawer-section" aria-label="Chủ đề quan tâm">
            <div className="drawer-section-head">
              <h3 className="drawer-section-title">Chủ đề quan tâm</h3>
              <span className="feed-domain">{draftInterests.length}/30</span>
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
                maxLength={100}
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

            {validationError && (
              <p role="alert" data-testid="personalize-validation-error" className="probe-result err">
                {validationError}
              </p>
            )}
          </section>

          {/* 2. Excluded topics */}
          <section className="drawer-section" aria-label="Chủ đề loại trừ">
            <div className="drawer-section-head">
              <h3 className="drawer-section-title">Chủ đề loại trừ</h3>
              <span className="feed-domain">{draftExcludes.length}/30</span>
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
                maxLength={100}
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
                {draftSourceIds.length === 0 ? "Tất cả nguồn" : `${draftSourceIds.length} nguồn`}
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
              <p className="feed-domain" data-testid="article-lang-selection">{draftArticleLanguages.join(", ")}</p>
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
                    onClick={() => setDraftArticleLanguages(opt.id ? [opt.id] : [])}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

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

        <div className="drawer-footer">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            data-testid="personalize-reset-btn"
            onClick={() => { if (onResetDefaults()) onClose(); }}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>Khôi phục mặc định</span>
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="personalize-apply-btn"
            onClick={handleApply}
          >
            Áp dụng
          </button>
        </div>
      </div>
    </>
  );
}
