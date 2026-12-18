import { AlertCircle, Compass, RefreshCw, SlidersHorizontal } from "lucide-react";

interface ZeroItemsStateProps {
  onAdjustFilters?: () => void;
}

export function ZeroItemsState({ onAdjustFilters }: ZeroItemsStateProps) {
  return (
    <section
      className="editorial-surface article-card"
      data-testid="zero-items-state"
      aria-label="Không có mục phù hợp"
    >
      <h2 className="article-headline">Không có bài viết nào phù hợp với bộ lọc hiện tại</h2>
      <p className="feed-desc">
        Các bài viết được chọn không thỏa mãn hồ sơ quan tâm, từ khóa loại trừ và bộ lọc hiện tại.
        Bạn có thể điều chỉnh tùy chọn rồi kiểm chứng lại.
      </p>
      {onAdjustFilters && (
        <div className="source-tag-group">
          <button type="button" className="btn btn-sm" onClick={onAdjustFilters}>
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>Quay lại Khám phá</span>
          </button>
        </div>
      )}
    </section>
  );
}

interface DiscoverEmptyStateProps {
  topicLabel: string;
  days: number;
  excludedCount: number;
  onOpenPersonalize: () => void;
  onViewAllTopic: () => void;
}

export function DiscoverEmptyState({
  topicLabel,
  days,
  excludedCount,
  onOpenPersonalize,
  onViewAllTopic,
}: DiscoverEmptyStateProps) {
  return (
    <section
      className="editorial-surface article-card"
      data-testid="discover-empty"
      aria-label="Chưa có bài viết phù hợp"
    >
      <h2 className="article-headline">Chưa có bài viết phù hợp trong mục này</h2>
      <p className="feed-desc" style={{ maxWidth: "66ch" }}>
        Không tìm thấy bài viết nào trong mục “{topicLabel}” ({days} ngày qua
        {excludedCount > 0 ? `, đang loại trừ ${excludedCount} chủ đề` : ""}). Bạn có thể mở rộng
        bộ lọc hoặc xem toàn bộ bài viết mới nhất trong kho dữ liệu.
      </p>
      <div className="source-tag-group">
        <button
          type="button"
          className="btn btn-sm"
          data-testid="discover-empty-personalize-btn"
          onClick={onOpenPersonalize}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span>Mở bộ lọc Tùy chỉnh</span>
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="discover-empty-all-btn"
          onClick={onViewAllTopic}
        >
          <Compass size={14} aria-hidden="true" />
          <span>Xem Tất cả bài viết</span>
        </button>
      </div>
    </section>
  );
}

interface DiscoverErrorStateProps {
  code: string;
  message: string;
  onRetry: (trigger: HTMLElement) => void;
}

export function DiscoverErrorState({ code, message, onRetry }: DiscoverErrorStateProps) {
  const needsRepair = code === "profile_needs_repair";
  return (
    <section
      role="alert"
      className="status-banner error"
      data-testid="discover-error"
      aria-label="Không thể tải bản tin khám phá"
    >
      <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="source-tag-group" style={{ marginBottom: "4px" }}>
          <strong>Không thể tải bản tin Khám phá</strong>
          <span className="meta-badge contradicted" translate="no">
            {code}
          </span>
        </div>
        <p style={{ margin: "0 0 10px" }}>{message}</p>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="discover-retry-btn"
          onClick={(event) => onRetry(event.currentTarget)}
        >
          <RefreshCw size={14} aria-hidden="true" />
          <span>{needsRepair ? "Chỉnh sửa bộ lọc" : "Thử lại"}</span>
        </button>
      </div>
    </section>
  );
}
