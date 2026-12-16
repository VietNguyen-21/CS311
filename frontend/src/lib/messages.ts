import type { FilterContentKind, NodeName, OriginType } from "../api/types.ts";

export const DEFAULT_PIPELINE_NODES: readonly NodeName[] = [
  "ingest",
  "load",
  "retrieve",
  "deduplicate",
  "rank",
  "history",
  "writer",
  "claim_extractor",
  "verifier",
  "editor",
  "finalize",
];

export const NODE_LABELS: Record<NodeName, string> = {
  ingest: "Tiếp nhận nguồn",
  load: "Nạp tài liệu",
  retrieve: "Truy xuất liên quan",
  deduplicate: "Khử trùng lặp",
  rank: "Xếp hạng",
  history: "Đối chiếu lịch sử",
  writer: "Soạn bản nháp",
  claim_extractor: "Tách nhận định",
  verifier: "Kiểm chứng nguồn",
  editor: "Hiệu đính",
  finalize: "Xuất bản kiểm chứng",
};

export const ORIGIN_LABELS: Record<OriginType, string> = {
  upload: "Tải lên",
  paste: "Dán văn bản",
  web: "Web",
};

export const CONTENT_KIND_LABELS: Record<FilterContentKind, string> = {
  full_text: "Toàn văn",
  abstract: "Tóm tắt học thuật",
  feed_summary: "Tóm tắt nguồn tin",
  release_notes: "Ghi chú phát hành",
};

const ERROR_MESSAGES: Record<string, string> = {
  byok_required:
    "Tính năng trích xuất bằng LLM (BYOK) yêu cầu khóa API. Vui lòng mở “Cấu hình BYOK” để nhập khóa hoặc chuyển sang “Tải trực tiếp (fetch)”.",
  invalid_llm_endpoint:
    "Cấu hình BYOK không hợp lệ (khóa phải dài 16–512 ký tự ASCII in được, Base URL phải dùng HTTPS công khai hợp lệ và không gửi Base URL/Model khi chưa có khóa).",
  option_not_allowed:
    "Tùy chọn dành riêng cho nhà phát triển không được phép khi máy chủ đang tắt chế độ phát triển.",
  option_unavailable:
    "Tùy chọn này hiện không khả dụng trên môi trường triển khai hiện tại.",
  unauthorized:
    "Yêu cầu chưa được xác thực hoặc thông tin xác thực không hợp lệ.",
  not_found: "Không tìm thấy tài nguyên hoặc tuyến API được yêu cầu.",
  export_unverified:
    "Không thể xuất bản tin chưa qua kiểm chứng (verify = false).",
  payload_too_large:
    "Dữ liệu gửi lên vượt quá giới hạn cho phép (tối đa 4 MB toàn yêu cầu, 1 MB mỗi tệp và giới hạn số lượng mục).",
  unsupported_media_type:
    "Định dạng tệp không được hỗ trợ. Vui lòng chỉ tải tệp .txt hoặc .md.",
  invalid_request:
    "Dữ liệu yêu cầu chưa hợp lệ. Vui lòng kiểm tra lại chủ đề quan tâm, nguồn đầu vào và các tham số.",
  invalid_encoding:
    "Tệp hoặc văn bản không đúng chuẩn mã hóa UTF-8. Vui lòng lưu lại dưới dạng UTF-8 rồi thử lại.",
  no_articles:
    "Không có bài viết hợp lệ nào sau bước tiếp nhận (nội dung quá ngắn dưới 30 ký tự, ngày trong tương lai hoặc không tải được URL).",
  internal_error:
    "Đã xảy ra lỗi nội bộ trên máy chủ. Vui lòng thử lại sau ít phút.",
  provider_error:
    "Nhà cung cấp LLM trả về lỗi hoặc vượt giới hạn phản hồi. Vui lòng kiểm tra khóa API, Base URL và tên mô hình.",
  pipeline_error:
    "Tiến trình kiểm chứng gặp sự cố khi xử lý tài liệu. Vui lòng thử lại.",
  timeout:
    "Quá thời gian xử lý tối đa của máy chủ. Hãy giảm số lượng tài liệu hoặc độ dài đầu vào rồi thử lại.",
  cancelled: "Tiến trình kiểm chứng đã được hủy.",
};

const WARNING_MESSAGES: Record<string, string> = {
  translation_requires_byok:
    "Bản dịch tiếng Việt yêu cầu khóa BYOK. Hệ thống tiếp tục xuất bản kết quả bằng ngôn ngữ gốc ở chế độ Local.",
  content_too_short:
    "Một hoặc nhiều mục có nội dung ngắn hơn 30 ký tự sau chuẩn hóa nên đã được bỏ qua.",
  future_dated:
    "Một hoặc nhiều bài viết có thời gian xuất bản ở tương lai nên đã bị loại bỏ theo quy tắc kiểm chứng.",
  fetch_blocked:
    "Một URL bị chặn bởi bộ lọc an toàn mạng (địa chỉ nội bộ hoặc không hợp lệ).",
  robots_disallowed:
    "Một URL không cho phép thu thập dữ liệu theo chính sách robots.txt của trang nguồn.",
  fetch_failed:
    "Không thể tải nội dung từ một URL (lỗi kết nối, hết thời gian chờ hoặc nội dung không hợp lệ).",
  llm_crawl_unverifiable:
    "Một đoạn trích xuất từ LLM không khớp nguyên văn với câu nguồn nên đã được bỏ qua.",
};

export function formatErrorMessage(code: string, serverMessage?: string): string {
  const mapped = ERROR_MESSAGES[code];
  if (mapped) {
    return mapped;
  }
  return serverMessage
    ? `Yêu cầu thất bại: ${serverMessage}`
    : "Đã xảy ra lỗi không xác định trong quá trình xử lý.";
}

export function formatWarningMessage(code: string, serverMessage?: string): string {
  const mapped = WARNING_MESSAGES[code];
  if (mapped) {
    return mapped;
  }
  if (serverMessage && serverMessage.trim().length > 0) {
    return `${code}: ${serverMessage}`;
  }
  return code;
}

const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const numberFormatter = new Intl.NumberFormat("vi-VN");

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return "Không rõ thời gian";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return dateFormatter.format(date);
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) {
    return "";
  }
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  return `${Math.round(ms)} ms`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${numberFormatter.format(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatCount(value: number): string {
  return numberFormatter.format(value);
}

export function formatRoundLabel(node: NodeName, round: number | null): string | null {
  if (round === null || (node !== "verifier" && node !== "editor")) {
    return null;
  }
  const displayRound = node === "verifier" ? round + 1 : Math.max(1, round);
  return `vòng ${displayRound}`;
}
