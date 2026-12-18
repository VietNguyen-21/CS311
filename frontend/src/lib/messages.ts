import type {
  ByokProbeResult,
  FilterContentKind,
  NodeName,
  OriginType,
} from "../api/types.ts";
import { modelIdForLabel } from "./llmProviders.ts";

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

export const MISSING_SOURCES_MESSAGE = "Vui lòng bật ít nhất 1 nguồn tin công nghệ để tổng hợp bản tin.";

export const ARTICLE_IDS_STALE_MESSAGE =
  "Một hoặc nhiều bài viết đã chọn không còn hợp lệ hoặc đã hết hạn lưu trữ. Vui lòng làm mới danh sách Khám phá và chọn lại.";

export function formatRetrieveError(
  code: string,
  stage?: string | null,
  errorKind?: string | null,
  serverMessage?: string,
): string {
  if (code === "provider_error" && stage === "rerank") {
    const kindLabels: Record<string, string> = {
      rate_limit: "giới hạn tốc độ (429)",
      timeout: "quá thời gian chờ",
      schema_error: "phản hồi không đúng cấu trúc",
      http_error: "lỗi kết nối HTTP",
      budget: "vượt giới hạn lượt gọi",
    };
    const kindText = errorKind && kindLabels[errorKind] ? ` (${kindLabels[errorKind]})` : "";
    return `Không thể xếp hạng lại kết quả tìm kiếm do lỗi nhà cung cấp AI${kindText}. Vui lòng thử lại sau ít phút.`;
  }
  if (code === "option_unavailable") {
    return "Nhà cung cấp AI mặc định của máy chủ chưa được cấu hình. Không thể xếp hạng lại kết quả tìm kiếm lúc này.";
  }
  if (code === "storage_unavailable") {
    return "Kho dữ liệu bài viết hiện không khả dụng. Vui lòng thử lại sau ít phút.";
  }
  return formatErrorMessage(code, serverMessage, false, errorKind);
}

export function sourceOverflowMessage(limit: number): string {
  return `Bản tin sẽ dùng ${limit} nguồn đang bật đầu tiên. Tắt bớt nguồn trong kho nguồn để chọn đúng những nguồn bạn muốn dùng.`;
}

const PROVIDER_ERROR_KIND_MESSAGES: Record<string, string> = {
  rate_limit:
    "Nhà cung cấp LLM đang giới hạn tốc độ (429). Vui lòng thử lại sau ít phút hoặc giảm số bài.",
  timeout:
    "Nhà cung cấp LLM phản hồi quá thời gian chờ. Vui lòng thử lại sau ít phút hoặc giảm số bài.",
  schema_error:
    "Phản hồi từ nhà cung cấp LLM không đúng định dạng cấu trúc yêu cầu. Vui lòng thử lại.",
  http_error:
    "Lỗi kết nối hoặc phản hồi HTTP từ nhà cung cấp LLM. Vui lòng thử lại sau ít phút.",
  budget:
    "Lượt xử lý đã vượt giới hạn số lần gọi AI cho phép. Hãy giảm số bài hoặc thử lại sau.",
};

const BYOK_ERROR_MESSAGES: Record<string, string> = {
  byok_required:
    "Để trích xuất bằng LLM, hãy nhập khóa API trong cấu hình BYOK hoặc chuyển sang tải trực tiếp.",
  invalid_llm_endpoint:
    "Cấu hình BYOK không hợp lệ (khóa phải dài 16–512 ký tự ASCII in được, Base URL phải dùng HTTPS công khai hợp lệ và không gửi Base URL/Model khi chưa có khóa).",
  provider_error:
    "Nhà cung cấp LLM trả về lỗi hoặc vượt giới hạn phản hồi. Hãy kiểm tra khóa API, Base URL và mã mô hình trong cấu hình BYOK.",
};

const SERVER_OPTION_UNAVAILABLE =
  "Máy chủ chưa hỗ trợ tùy chọn này. Hãy liên hệ quản trị viên nếu sự cố tiếp diễn.";

const ERROR_MESSAGES: Record<string, string> = {
  byok_required: SERVER_OPTION_UNAVAILABLE,
  invalid_llm_endpoint: SERVER_OPTION_UNAVAILABLE,
  option_not_allowed:
    "Tùy chọn dành riêng cho nhà phát triển không được phép khi máy chủ đang tắt chế độ phát triển.",
  option_unavailable:
    SERVER_OPTION_UNAVAILABLE,
  unauthorized:
    "Yêu cầu chưa được xác thực hoặc thông tin xác thực không hợp lệ.",
  invalid_token:
    "Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.",
  not_found: "Không tìm thấy tài nguyên hoặc tuyến API được yêu cầu.",
  source_limit_reached: "Tài khoản đã chạm giới hạn 10 nguồn đang bật. Hãy tải lại danh sách nguồn, tắt bớt nguồn rồi thử lại.",
  export_unverified:
    "Không thể xuất bản tin chưa qua kiểm chứng (verify = false).",
  cron_unavailable:
    "Dịch vụ làm mới nguồn tin định kỳ chưa được cấu hình trên máy chủ.",
  storage_unavailable:
    "Kho lưu trữ dữ liệu trên máy chủ hiện không sẵn sàng. Vui lòng thử lại sau.",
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
    "Dịch vụ AI máy chủ gặp sự cố. Hãy thử lại sau ít phút hoặc liên hệ quản trị viên nếu lỗi tiếp diễn.",
  pipeline_error:
    "Tiến trình kiểm chứng gặp sự cố khi xử lý tài liệu. Vui lòng thử lại.",
  stream_incomplete:
    "Luồng kiểm chứng kết thúc trước khi nhận đủ kết quả. Vui lòng chạy lại.",
  timeout:
    "Quá thời gian xử lý tối đa của máy chủ. Hãy giảm số lượng tài liệu hoặc độ dài đầu vào rồi thử lại.",
  cancelled: "Tiến trình kiểm chứng đã được hủy.",
};

const WARNING_MESSAGES: Record<string, string> = {
  translation_requires_byok: "Chế độ Local giữ nguyên ngôn ngữ gốc.",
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
  feed_rejected:
    "Một nguồn RSS/Atom/GitHub trả về định dạng không hợp lệ hoặc bị bộ lọc an toàn từ chối.",
  corpus_miss:
    "Kho dùng chung chưa có bài phù hợp cho nguồn này. Hệ thống đã chuyển sang tải trực tiếp từ nguồn gốc.",
  llm_crawl_unverifiable:
    "Một đoạn trích xuất từ LLM không khớp nguyên văn với câu nguồn nên đã được bỏ qua.",
  local_verification:
    "Kiểm chứng Local chỉ đối chiếu khớp chính xác với câu nguồn và bỏ qua diễn đạt lại; không thay thế bộ kiểm tra sự thật độc lập.",
  synthetic_data:
    "Dữ liệu mô phỏng (demo): bộ mẫu phục vụ thử nghiệm, không phản ánh chất lượng thực tế.",
  verification_disabled:
    "Thử nghiệm tắt kiểm chứng: kết quả đầu ra ở trạng thái chưa được kiểm chứng.",
  verifier_blocked:
    "Bộ kiểm chứng đã chặn một số nhận định vì thiếu hoặc sai con trỏ câu nguồn; chỉ nhận định hợp lệ được xuất bản.",
  no_eligible_articles:
    "Không có bài viết phù hợp trong khoảng thời gian đã chọn. Hãy bổ sung nguồn hoặc mở rộng cửa sổ ngày.",
  dedup_budget_reached:
    "Đã chạm giới hạn số cặp so sánh khử trùng lặp; các bài viết còn lại được giữ tách riêng để đảm bảo an toàn.",
  supplementary_translation:
    "Bản dịch tiếng Việt chỉ mang tính bổ trợ và chưa qua bước kiểm chứng song ngữ độc lập.",
};

/**
 * Standing operational disclaimers emitted by normal runs rather than errors or
 * data problems (post-verification Vietnamese translation is supplementary,
 * local verification checks exact source matches only, and local runs retain
 * original language). Kept visible for honesty, but shown as neutral notices
 * ("Lưu ý") instead of yellow warnings.
 */
export const NOTICE_CODES: ReadonlySet<string> = new Set([
  "supplementary_translation",
  "local_verification",
  "translation_requires_byok",
]);

const SERVER_WARNING_TEXT_TO_CODE: Record<string, string> = {
  "Skipped article text shorter than 30 characters.": "content_too_short",
  "Skipped an article dated after the run time.": "future_dated",
  "The URL is blocked by the fetch policy.": "fetch_blocked",
  "The site does not permit fetching this resource.": "robots_disallowed",
  "The resource could not be fetched.": "fetch_failed",
  "The feed could not be parsed safely.": "feed_rejected",
  "The source feed could not be parsed.": "feed_rejected",
  "Kho dùng chung chưa có bài phù hợp cho nguồn này. Đang lấy bài trực tiếp từ nguồn.": "corpus_miss",
  "The model extraction contained too little verifiable source text.": "llm_crawl_unverifiable",
  "Vietnamese translation needs an LLM API key. English text was retained.":
    "translation_requires_byok",
  "Vietnamese translation requires an LLM API key; English source-checked text retained.":
    "translation_requires_byok",
  "SYNTHETIC DATA: fictional classroom fixtures; never report these scores as real-world quality.":
    "synthetic_data",
  "Local verification checks exact source consistency and abstains on paraphrases; it is not an independent truth detector.":
    "local_verification",
  "ABLATION: verification is disabled; output is explicitly unverified.": "verification_disabled",
  "The verifier blocked claims with missing, duplicate or invalid source decisions.":
    "verifier_blocked",
  "No eligible articles in this time window. Collect sources or widen the date range.":
    "no_eligible_articles",
  "Dedup pair budget reached; remaining articles kept separate conservatively.":
    "dedup_budget_reached",
  "Vietnamese translation is supplementary and has not received an independent bilingual verification.":
    "supplementary_translation",
};

const CROSS_ENCODER_WARNING_RE =
  /^Cross-encoder ranks\/deduplicates only\. Claims are verified separately by (.+)\.$/;
const UNSAFE_URLS_WARNING_RE = /^Skipped (\d+) articles with unsafe source URLs\.$/;

export interface DisplayWarning {
  key: string;
  code: string;
  message: string;
}

function resolveKnownWarning(code: string, message: string): DisplayWarning | null {
  if (code && WARNING_MESSAGES[code]) {
    return { key: `known:${code}`, code, message: WARNING_MESSAGES[code] };
  }
  if (message && WARNING_MESSAGES[message]) {
    return { key: `known:${message}`, code: message, message: WARNING_MESSAGES[message] };
  }
  const candidate = message || code;
  const mappedCode = SERVER_WARNING_TEXT_TO_CODE[candidate];
  if (mappedCode && WARNING_MESSAGES[mappedCode]) {
    return { key: `known:${mappedCode}`, code: mappedCode, message: WARNING_MESSAGES[mappedCode] };
  }
  const crossEncoderMatch = CROSS_ENCODER_WARNING_RE.exec(candidate);
  if (crossEncoderMatch) {
    const verifier = crossEncoderMatch[1];
    return {
      key: `known:cross_encoder_scope:${verifier}`,
      code: "cross_encoder_scope",
      message: `Mô hình cross-encoder chỉ dùng để xếp hạng và khử trùng lặp; các nhận định được kiểm chứng riêng bởi ${verifier}.`,
    };
  }
  const unsafeUrlsMatch = UNSAFE_URLS_WARNING_RE.exec(candidate);
  if (unsafeUrlsMatch) {
    const count = unsafeUrlsMatch[1];
    return {
      key: `known:unsafe_source_urls:${count}`,
      code: "unsafe_source_urls",
      message: `Đã bỏ qua ${count} bài viết có đường dẫn nguồn không an toàn.`,
    };
  }
  return null;
}

export function formatErrorMessage(
  code: string,
  serverMessage?: string,
  useByokAdvice = false,
  errorKind?: string | null,
): string {
  if (code === "provider_error" && errorKind) {
    const kindMessage = PROVIDER_ERROR_KIND_MESSAGES[errorKind];
    if (kindMessage) {
      return kindMessage;
    }
  }
  const mapped = (useByokAdvice ? BYOK_ERROR_MESSAGES[code] : undefined) ?? ERROR_MESSAGES[code];
  if (mapped) {
    return mapped;
  }
  return serverMessage
    ? `Yêu cầu thất bại: ${serverMessage}`
    : "Đã xảy ra lỗi không xác định trong quá trình xử lý.";
}

export function collectDisplayWarnings(
  streamWarnings: ReadonlyArray<{ code: string; message: string }>,
  resultWarnings?: readonly string[],
): DisplayWarning[] {
  const output: DisplayWarning[] = [];
  const seenKeys = new Set<string>();
  const seenRawMessages = new Set<string>();

  const pushUnique = (item: DisplayWarning, rawMessage?: string) => {
    if (seenKeys.has(item.key)) {
      return;
    }
    seenKeys.add(item.key);
    if (rawMessage) {
      seenRawMessages.add(rawMessage);
    }
    output.push(item);
  };

  for (const warning of streamWarnings) {
    const rawCode = warning.code.trim();
    const rawMessage = warning.message.trim();
    const known = resolveKnownWarning(rawCode, rawMessage);
    if (known) {
      pushUnique(known, rawMessage || undefined);
      continue;
    }
    const text = rawMessage || rawCode;
    if (!text) {
      continue;
    }
    const badgeCode = rawCode && rawCode !== text ? rawCode : "warning";
    const key = badgeCode === "warning" ? `msg:${text}` : `pair:${badgeCode}:${text}`;
    pushUnique({ key, code: badgeCode, message: text }, text);
  }

  for (const entry of resultWarnings ?? []) {
    const text = entry.trim();
    if (!text) {
      continue;
    }
    const known = resolveKnownWarning(text, text);
    if (known) {
      pushUnique(known, text);
      continue;
    }
    if (seenRawMessages.has(text)) {
      continue;
    }
    pushUnique({ key: `msg:${text}`, code: "warning", message: text }, text);
  }

  return output;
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
  if (bytes < 1000) {
    return `${numberFormatter.format(bytes)} B`;
  }
  if (bytes < 1_000_000) {
    return `${(bytes / 1000).toFixed(1)} KB`;
  }
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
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

const PROBE_REASON_MESSAGES: Record<string, string> = {
  auth_failed: "Xác thực thất bại — khóa API không đúng hoặc không có quyền truy cập.",
  not_found: "Không tìm thấy đường dẫn /models trên Base URL đã cấu hình.",
  unreachable: "Không thể kết nối tới máy chủ cung cấp LLM.",
  timeout: "Hết thời gian chờ khi kiểm tra kết nối tới máy chủ LLM.",
  bad_response: "Máy chủ LLM trả về phản hồi không hợp lệ hoặc vượt giới hạn kích thước.",
};

export function formatProbeResult(result: ByokProbeResult): {
  ok: boolean;
  message: string;
} {
  const latency = formatDurationMs(result.latency_ms);
  if (result.ok) {
    const model = modelIdForLabel(result.model);
    const provider = model ? `${result.provider_host} · ${model}` : result.provider_host;
    const modelNote =
      result.model_listed === true
        ? "mô hình có trong danh sách"
        : result.model_listed === false
          ? "lưu ý: mô hình không có trong danh sách /models"
          : "kết nối sẵn sàng";
    return {
      ok: true,
      message: `Kết nối thành công tới ${provider} (${modelNote}) · ${latency}`,
    };
  }
  const reasonText =
    PROBE_REASON_MESSAGES[result.reason] ??
    `Kiểm tra kết nối thất bại (${result.reason}).`;
  return {
    ok: false,
    message: latency ? `${reasonText} (${latency})` : reasonText,
  };
}
