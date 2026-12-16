import { FileSearch, FileText, Globe, ShieldCheck, Upload } from "lucide-react";
import type { OriginType } from "../api/types.ts";

interface FirstLoadEmptyStateProps {
  onSelectTab: (tab: OriginType) => void;
}

const WAYS_IN: ReadonlyArray<{
  tab: OriginType;
  title: string;
  description: string;
  hint: string;
}> = [
  {
    tab: "paste",
    title: "Dán văn bản",
    description:
      "Dán một bài viết dài hoặc nhập danh sách nhiều bài viết kèm tiêu đề và thời gian xuất bản.",
    hint: "Tối thiểu 30 ký tự · Chạy ngay ở chế độ Local",
  },
  {
    tab: "upload",
    title: "Tải tệp .txt / .md",
    description:
      "Kéo thả tối đa 10 tệp ghi chú hoặc tài liệu Markdown chuẩn UTF-8 để đối chiếu theo từng câu.",
    hint: "≤ 1 MB mỗi tệp · ≤ 4 MB tổng dung lượng",
  },
  {
    tab: "web",
    title: "URL / Crawl Web",
    description:
      "Nhập 1–10 địa chỉ bài viết công khai để tải trực tiếp (fetch) hoặc trích xuất bằng LLM (BYOK).",
    hint: "Tự động kiểm tra SSRF & robots.txt",
  },
];

export function FirstLoadEmptyState({ onSelectTab }: FirstLoadEmptyStateProps) {
  return (
    <section
      data-testid="empty-state"
      aria-label="Hướng dẫn bắt đầu"
      className="rounded-lg border border-border bg-surface p-5 sm:p-6"
    >
      <div className="max-w-2xl">
        <div className="inline-flex items-center gap-1.5 rounded border border-supported-border bg-supported-bg px-2.5 py-0.5 text-xs font-medium text-supported">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Kiểm chứng từng câu nguồn (chỉ mục 0-based)</span>
        </div>
        <h2 className="mt-3 font-serif text-xl font-semibold text-balance text-ink sm:text-2xl">
          Ba cách đưa tài liệu vào bàn kiểm chứng
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
          Mọi nhận định xuất bản đều được đối chiếu nguyên văn với câu nguồn tương ứng. Chọn một
          trong ba nguồn đầu vào bên dưới và nhập chủ đề bạn quan tâm để bắt đầu.
        </p>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-3.5 md:grid-cols-3">
        {WAYS_IN.map((way) => (
          <button
            key={way.tab}
            type="button"
            onClick={() => onSelectTab(way.tab)}
            className="flex flex-col items-start rounded-md border border-border bg-bg/60 p-4 text-left transition-colors duration-150 hover:border-accent hover:bg-accent-soft/50"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded border border-border bg-surface text-accent">
              {way.tab === "paste" && <FileText className="h-4 w-4" aria-hidden="true" />}
              {way.tab === "upload" && <Upload className="h-4 w-4" aria-hidden="true" />}
              {way.tab === "web" && <Globe className="h-4 w-4" aria-hidden="true" />}
            </span>
            <span className="mt-3 font-serif text-base font-semibold text-ink">{way.title}</span>
            <span className="mt-1 text-xs leading-relaxed text-ink-muted">{way.description}</span>
            <span className="mt-auto pt-3 font-mono text-[11px] text-ink-muted">{way.hint}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function ZeroItemsState() {
  return (
    <section
      data-testid="zero-items-state"
      aria-label="Không có kết quả đạt kiểm chứng"
      className="rounded-lg border border-border bg-surface p-6 text-center"
    >
      <FileSearch className="mx-auto h-7 w-7 text-ink-muted" aria-hidden="true" />
      <h3 className="mt-3 font-serif text-lg font-semibold text-ink">
        Không có mục nào vượt qua bước kiểm chứng
      </h3>
      <p className="mx-auto mt-1.5 max-w-lg text-sm leading-relaxed text-ink-muted">
        Tài liệu đầu vào có thể nằm ngoài phạm vi chủ đề/bộ lọc, bị loại trừ theo chủ đề không mong
        muốn, hoặc không có nhận định nào khớp đủ bằng chứng từ câu nguồn. Hãy mở rộng chủ đề quan
        tâm hoặc nới lỏng cửa sổ ngày rồi thử lại.
      </p>
    </section>
  );
}
