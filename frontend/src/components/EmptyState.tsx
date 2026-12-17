import { Rss, ShieldCheck, SlidersHorizontal, Zap } from "lucide-react";

interface FirstLoadEmptyStateProps {
  profileName: string;
  activeSourcesCount: number;
  isRunning: boolean;
  serverAiUnavailable?: boolean;
  onSynthesize: () => void;
  onOpenSources: () => void;
}

export function FirstLoadEmptyState({
  profileName,
  activeSourcesCount,
  isRunning,
  serverAiUnavailable = false,
  onSynthesize,
  onOpenSources,
}: FirstLoadEmptyStateProps) {
  return (
    <section
      className="glass-surface article-card"
      data-testid="empty-state"
      aria-label="Sẵn sàng tổng hợp bản tin"
    >
      <div className="article-meta-row">
        <span className="meta-badge verified">
          <ShieldCheck size={13} aria-hidden="true" />
          <span>Đối chiếu nguyên văn câu nguồn</span>
        </span>
        <span className="meta-badge ttl">
          {activeSourcesCount} nguồn công nghệ đang bật
        </span>
      </div>

      <h2 className="article-headline">
        Sẵn sàng tổng hợp bản tin công nghệ cho hồ sơ “{profileName}”
      </h2>

      <p className="feed-desc" style={{ maxWidth: "66ch" }}>
        VeriBrief thu thập trực tiếp từ các nguồn RSS, arXiv và GitHub bạn đang theo dõi, đối chiếu
        từng nhận định với nguyên văn câu nguồn và tự động chặn thông tin mâu thuẫn trước khi xuất
        bản.
      </p>

      <div className="source-tag-group">
        <button
          type="button"
          className="btn btn-primary"
          data-testid="empty-synthesize-btn"
          disabled={isRunning || activeSourcesCount === 0 || serverAiUnavailable}
          aria-describedby={serverAiUnavailable ? "server-ai-unavailable-notice" : undefined}
          onClick={onSynthesize}
        >
          <Zap size={16} aria-hidden="true" />
          <span>Tổng hợp bản tin ngay</span>
        </button>

        <button
          type="button"
          className="btn"
          data-testid="empty-open-sources-btn"
          onClick={onOpenSources}
        >
          <Rss size={15} aria-hidden="true" />
          <span>Tùy chỉnh nguồn tin ({activeSourcesCount})</span>
        </button>
      </div>
    </section>
  );
}

interface ZeroItemsStateProps {
  onAdjustFilters?: () => void;
}

export function ZeroItemsState({ onAdjustFilters }: ZeroItemsStateProps) {
  return (
    <section
      className="glass-surface article-card"
      data-testid="zero-items-state"
      aria-label="Không có mục phù hợp"
    >
      <h2 className="article-headline">Không có bài viết nào phù hợp với bộ lọc hiện tại</h2>
      <p className="feed-desc">
        Các nguồn đang theo dõi không có bài viết thỏa mãn hồ sơ quan tâm, từ khóa loại trừ và khung
        thời gian vừa chọn. Bạn có thể mở rộng khung thời gian, điều chỉnh chủ đề hoặc bật thêm
        nguồn tin rồi chạy lại.
      </p>
      {onAdjustFilters && (
        <div className="source-tag-group">
          <button type="button" className="btn btn-sm" onClick={onAdjustFilters}>
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>Xem kho nguồn tin</span>
          </button>
        </div>
      )}
    </section>
  );
}
