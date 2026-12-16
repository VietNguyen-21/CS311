import { Ban, ChevronDown, ChevronRight, Filter, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { OutputLanguage } from "../api/types.ts";
import { EXCLUDE_PRESETS, INTEREST_PRESETS } from "../lib/presets.ts";
import type { UserProfile } from "../lib/presets.ts";

interface FilterBarProps {
  profiles: readonly UserProfile[];
  activeProfile: UserProfile;
  days: number;
  language: OutputLanguage;
  activeSourcesCount: number;
  onSelectProfile: (profileId: string) => void;
  onDaysChange: (days: number) => void;
  onLanguageChange: (language: OutputLanguage) => void;
  onJumpToSources: () => void;
  onUpdateProfile: (profileId: string, updater: (prev: UserProfile) => UserProfile) => void;
  onNotify: (message: string) => void;
}

export function FilterBar({
  profiles,
  activeProfile,
  days,
  language,
  activeSourcesCount,
  onSelectProfile,
  onDaysChange,
  onLanguageChange,
  onJumpToSources,
  onUpdateProfile,
  onNotify,
}: FilterBarProps) {
  const [openPopover, setOpenPopover] = useState<"interest" | "exclude" | null>(null);
  const [chipsExpanded, setChipsExpanded] = useState(false);
  const [interestOtherChecked, setInterestOtherChecked] = useState(false);
  const [excludeOtherChecked, setExcludeOtherChecked] = useState(false);
  const [interestDraft, setInterestDraft] = useState("");
  const [excludeDraft, setExcludeDraft] = useState("");

  const stripRef = useRef<HTMLDivElement>(null);
  const interestInputRef = useRef<HTMLInputElement>(null);
  const excludeInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!openPopover) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (stripRef.current && !stripRef.current.contains(event.target as Node)) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenPopover(null);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openPopover]);

  const toggleInterest = (label: string, checked: boolean) => {
    onUpdateProfile(activeProfile.id, (prev) => {
      if (checked) {
        if (prev.interests.includes(label) || prev.interests.length >= 30) return prev;
        return { ...prev, interests: [...prev.interests, label] };
      }
      return { ...prev, interests: prev.interests.filter((item) => item !== label) };
    });
  };

  const toggleExclude = (label: string, checked: boolean) => {
    onUpdateProfile(activeProfile.id, (prev) => {
      if (checked) {
        if (prev.excludes.includes(label) || prev.excludes.length >= 30) return prev;
        return { ...prev, excludes: [...prev.excludes, label] };
      }
      return { ...prev, excludes: prev.excludes.filter((item) => item !== label) };
    });
  };

  const addCustomInterest = () => {
    const clean = interestDraft.trim();
    if (!clean) return;
    if (clean.length > 100) {
      onNotify("Chủ đề quan tâm không vượt quá 100 ký tự.");
      return;
    }
    if (activeProfile.interests.includes(clean)) {
      onNotify(`Chủ đề “${clean}” đã có trong danh sách.`);
      return;
    }
    if (activeProfile.interests.length >= 30) {
      onNotify("Tối đa 30 chủ đề quan tâm.");
      return;
    }
    onUpdateProfile(activeProfile.id, (prev) => ({
      ...prev,
      interests: [...prev.interests, clean],
    }));
    setInterestDraft("");
    onNotify(`Đã thêm chủ đề quan tâm “${clean}”.`);
  };

  const addCustomExclude = () => {
    const clean = excludeDraft.trim();
    if (!clean) return;
    if (clean.length > 100) {
      onNotify("Chủ đề loại trừ không vượt quá 100 ký tự.");
      return;
    }
    if (activeProfile.excludes.includes(clean)) {
      onNotify(`Từ khóa loại trừ “${clean}” đã có trong danh sách.`);
      return;
    }
    if (activeProfile.excludes.length >= 30) {
      onNotify("Tối đa 30 chủ đề loại trừ.");
      return;
    }
    onUpdateProfile(activeProfile.id, (prev) => ({
      ...prev,
      excludes: [...prev.excludes, clean],
    }));
    setExcludeDraft("");
    onNotify(`Đã thêm chủ đề loại trừ “${clean}”.`);
  };

  const resetFilters = (which: "interest" | "exclude") => {
    onUpdateProfile(activeProfile.id, (prev) => ({
      ...prev,
      ...(which === "interest" ? { interests: [...prev.defaultInterests] } : {}),
      ...(which === "exclude" ? { excludes: [...prev.defaultExcludes] } : {}),
    }));
    onNotify(`Đã khôi phục bộ lọc mặc định cho hồ sơ “${activeProfile.name}”.`);
  };

  const totalChips = activeProfile.interests.length + activeProfile.excludes.length;

  return (
    <div className="glass-surface edition-panel" data-testid="edition-filter-bar">
      <div className="edition-top-row">
        <div className="edition-controls-grid">
          <div className="field-inline">
            <label className="field-label" htmlFor="brief-profile-select">
              Hồ sơ quan tâm
            </label>
            <select
              id="brief-profile-select"
              data-testid="brief-profile-select"
              className="glass-select"
              value={activeProfile.id}
              onChange={(event) => onSelectProfile(event.target.value)}
            >
              {profiles.map((prof) => (
                <option key={prof.id} value={prof.id}>
                  {prof.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field-inline">
            <label className="field-label" htmlFor="brief-horizon-select">
              Khung thời gian
            </label>
            <select
              id="brief-horizon-select"
              data-testid="brief-horizon-select"
              className="glass-select"
              value={days}
              onChange={(event) => onDaysChange(Number(event.target.value))}
            >
              <option value={1}>24 giờ qua</option>
              <option value={7}>7 ngày qua</option>
              <option value={30}>30 ngày qua</option>
            </select>
          </div>

          <div className="field-inline">
            <label className="field-label" htmlFor="brief-lang-select">
              Ngôn ngữ
            </label>
            <select
              id="brief-lang-select"
              data-testid="brief-lang-select"
              className="glass-select"
              value={language}
              onChange={(event) => onLanguageChange(event.target.value as OutputLanguage)}
            >
              <option value="vi">Tiếng Việt</option>
              <option value="en">Tiếng Anh</option>
            </select>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-sm btn-ghost"
          data-testid="jump-to-sources-btn"
          onClick={onJumpToSources}
        >
          <span>{activeSourcesCount} nguồn tin đang theo dõi</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="chips-strip" ref={stripRef}>
        <div className="filter-bar-head">
          <div className="filter-triggers">
            {/* Lọc quan tâm Trigger + Floating Popover */}
            <div className="filter-anchor">
              <button
                type="button"
                className="filter-trigger-btn"
                data-testid="interest-filter-btn"
                aria-expanded={openPopover === "interest"}
                aria-controls="interest-popover"
                onClick={() =>
                  setOpenPopover((prev) => (prev === "interest" ? null : "interest"))
                }
              >
                <Filter size={14} aria-hidden="true" />
                <span>Lọc quan tâm</span>
                <span className="filter-count-pill">{activeProfile.interests.length}</span>
              </button>

              <div
                id="interest-popover"
                data-testid="interest-popover"
                role="dialog"
                aria-label="Bộ lọc chủ đề quan tâm"
                className={`filter-popover${openPopover === "interest" ? " open" : ""}`}
              >
                <div className="popover-head">
                  <h3 className="popover-title">Chọn chủ đề quan tâm</h3>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid="interest-popover-close"
                    onClick={() => setOpenPopover(null)}
                  >
                    Xong
                  </button>
                </div>
                <p className="popover-hint">
                  Lọc tự động bằng truy xuất BM25 + LSA và mở rộng từ đồng nghĩa — bắt cả các bài
                  viết liên quan mà không cần khớp chính xác từng chữ.
                </p>
                <div className="preset-pills-grid">
                  {INTEREST_PRESETS.map((preset) => {
                    const checked = activeProfile.interests.includes(preset.label);
                    return (
                      <label
                        key={preset.label}
                        className={`preset-check-pill${checked ? " checked" : ""}`}
                        data-testid={`interest-preset-${preset.label}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => toggleInterest(preset.label, event.target.checked)}
                        />
                        <span>{preset.label}</span>
                      </label>
                    );
                  })}
                </div>
                <div className="other-toggle-box">
                  <label className="other-checkbox-label">
                    <input
                      type="checkbox"
                      data-testid="interest-other-checkbox"
                      checked={interestOtherChecked}
                      onChange={(event) => {
                        setInterestOtherChecked(event.target.checked);
                        if (event.target.checked) {
                          requestAnimationFrame(() => interestInputRef.current?.focus());
                        }
                      }}
                    />
                    <span>Khác (tự nhập)</span>
                  </label>
                  {interestOtherChecked && (
                    <div className="other-input-wrap">
                      <input
                        ref={interestInputRef}
                        type="text"
                        className="glass-input"
                        data-testid="interest-other-input"
                        value={interestDraft}
                        onChange={(event) => setInterestDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            addCustomInterest();
                          }
                        }}
                        placeholder="Nhập chủ đề quan tâm khác rồi nhấn Enter..."
                        aria-label="Nhập chủ đề quan tâm khác"
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-testid="interest-other-add-btn"
                        onClick={addCustomInterest}
                      >
                        Thêm
                      </button>
                    </div>
                  )}
                </div>
                <div className="popover-foot">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid="interest-reset-btn"
                    onClick={() => resetFilters("interest")}
                  >
                    Khôi phục mặc định
                  </button>
                  <span className="feed-domain">
                    {activeProfile.interests.length}/30 chủ đề
                  </span>
                </div>
              </div>
            </div>

            {/* Lọc loại trừ Trigger + Floating Popover */}
            <div className="filter-anchor">
              <button
                type="button"
                className="filter-trigger-btn exclude-trigger"
                data-testid="exclude-filter-btn"
                aria-expanded={openPopover === "exclude"}
                aria-controls="exclude-popover"
                onClick={() =>
                  setOpenPopover((prev) => (prev === "exclude" ? null : "exclude"))
                }
              >
                <Ban size={14} aria-hidden="true" />
                <span>Lọc loại trừ</span>
                <span className="filter-count-pill">{activeProfile.excludes.length}</span>
              </button>

              <div
                id="exclude-popover"
                data-testid="exclude-popover"
                role="dialog"
                aria-label="Bộ lọc chủ đề loại trừ"
                className={`filter-popover${openPopover === "exclude" ? " open" : ""}`}
              >
                <div className="popover-head">
                  <h3 className="popover-title">Chọn chủ đề muốn loại trừ</h3>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid="exclude-popover-close"
                    onClick={() => setOpenPopover(null)}
                  >
                    Xong
                  </button>
                </div>
                <p className="popover-hint">
                  Mọi bài viết khớp từ khóa hoặc chủ đề loại trừ sẽ bị lọc bỏ ngay trước bước truy
                  xuất và không xuất hiện trong bản tin.
                </p>
                <div className="preset-pills-grid">
                  {EXCLUDE_PRESETS.map((preset) => {
                    const checked = activeProfile.excludes.includes(preset.label);
                    return (
                      <label
                        key={preset.label}
                        className={`preset-check-pill exclude-opt${checked ? " checked" : ""}`}
                        data-testid={`exclude-preset-${preset.label}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => toggleExclude(preset.label, event.target.checked)}
                        />
                        <span>{preset.label}</span>
                      </label>
                    );
                  })}
                </div>
                <div className="other-toggle-box">
                  <label className="other-checkbox-label exclude-other">
                    <input
                      type="checkbox"
                      data-testid="exclude-other-checkbox"
                      checked={excludeOtherChecked}
                      onChange={(event) => {
                        setExcludeOtherChecked(event.target.checked);
                        if (event.target.checked) {
                          requestAnimationFrame(() => excludeInputRef.current?.focus());
                        }
                      }}
                    />
                    <span>Khác (tự nhập)</span>
                  </label>
                  {excludeOtherChecked && (
                    <div className="other-input-wrap">
                      <input
                        ref={excludeInputRef}
                        type="text"
                        className="glass-input"
                        data-testid="exclude-other-input"
                        value={excludeDraft}
                        onChange={(event) => setExcludeDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            addCustomExclude();
                          }
                        }}
                        placeholder="Nhập chủ đề loại trừ khác rồi nhấn Enter..."
                        aria-label="Nhập chủ đề loại trừ khác"
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        data-testid="exclude-other-add-btn"
                        onClick={addCustomExclude}
                      >
                        Thêm
                      </button>
                    </div>
                  )}
                </div>
                <div className="popover-foot">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid="exclude-reset-btn"
                    onClick={() => resetFilters("exclude")}
                  >
                    Khôi phục mặc định
                  </button>
                  <span className="feed-domain">
                    {activeProfile.excludes.length}/30 loại trừ
                  </span>
                </div>
              </div>
            </div>
          </div>

          <button
            type="button"
            className="chips-toggle-btn"
            data-testid="toggle-filter-chips-btn"
            aria-expanded={chipsExpanded}
            aria-controls="chips-collapse-box"
            onClick={() => setChipsExpanded((prev) => !prev)}
          >
            <span>
              {chipsExpanded
                ? "Thu gọn lọc"
                : totalChips > 0
                  ? `Hiện ${totalChips} thẻ lọc`
                  : "Chưa có thẻ lọc"}
            </span>
            <ChevronDown size={14} className="chips-toggle-chevron" aria-hidden="true" />
          </button>
        </div>

        <div
          id="chips-collapse-box"
          data-testid="filter-chips-box"
          className={`chips-collapse-box${chipsExpanded ? " expanded" : ""}`}
          aria-hidden={!chipsExpanded}
        >
          <div className="chips-collapse-inner">
            <div className="active-chips-flow">
              {activeProfile.interests.map((tag) => (
                <span key={`int-${tag}`} className="topic-chip wrap-anywhere">
                  <span>{tag}</span>
                  <button
                    type="button"
                    className="topic-chip-remove"
                    aria-label={`Gỡ chủ đề quan tâm ${tag}`}
                    tabIndex={chipsExpanded ? 0 : -1}
                    onClick={() => toggleInterest(tag, false)}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </span>
              ))}

              {activeProfile.excludes.map((tag) => (
                <span key={`exc-${tag}`} className="topic-chip exclude wrap-anywhere">
                  <span>− {tag}</span>
                  <button
                    type="button"
                    className="topic-chip-remove"
                    aria-label={`Gỡ từ khóa loại trừ ${tag}`}
                    tabIndex={chipsExpanded ? 0 : -1}
                    onClick={() => toggleExclude(tag, false)}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </span>
              ))}

              {totalChips === 0 && (
                <span className="feed-domain">
                  Chưa chọn bộ lọc nào — vui lòng chọn ít nhất 1 chủ đề quan tâm trước khi tổng hợp.
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
