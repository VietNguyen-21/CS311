"""Public Workbench failures use fixed, input-independent messages."""

from pydantic import ValidationError as ValidationError

MODELS_EXTRA_MESSAGE = (
    "Sentence Transformers is not installed; sentence_transformer/cross_encoder needs "
    "the 'models' extra (uv sync --extra models)"
)


class InvalidServiceInput(ValueError):
    """An invalid offline evaluation or annotation input."""


_ERRORS = {
    "invalid_request": (422, "The brief request is invalid."),
    "no_articles": (422, "No valid articles survived ingestion."),
    "invalid_encoding": (422, "Article text must be valid UTF-8."),
    "unsupported_media_type": (415, "Upload a UTF-8 .txt or .md file with a supported text MIME type."),
    "payload_too_large": (413, "The brief request exceeds an input size limit."),
    "byok_required": (400, "LLM Crawl needs X-LLM-Api-Key."),
    "invalid_llm_endpoint": (400, "The LLM headers or endpoint are invalid."),
    "option_not_allowed": (400, "The requested option needs dev mode."),
    "option_unavailable": (400, "The requested option is unavailable."),
    "not_found": (404, "The requested resource was not found."),
    "export_unverified": (409, "An unverified run cannot be exported."),
    "source_limit_reached": (409, "Chỉ có thể bật tối đa 10 nguồn tin. Hãy tắt bớt nguồn rồi thử lại."),
    "internal_error": (500, "The brief could not be generated."),
    "provider_error": (500, "The model provider could not complete the request."),
    "cron_unavailable": (503, "Dịch vụ làm mới kho bài viết chưa được cấu hình."),
    "storage_unavailable": (503, "Kho dữ liệu hiện không khả dụng."),
    "timeout": (500, "The brief exceeded the run deadline."),
    "unauthorized": (401, "Yêu cầu chưa được xác thực."),
    "invalid_token": (401, "Phiên đăng nhập không hợp lệ hoặc đã hết hạn."),
}


class WorkbenchError(Exception):
    def __init__(
        self, code: str, status: int | None = None, *,
        message: str | None = None, error_kind: str | None = None, stage: str | None = None,
    ):
        default_status, default_message = _ERRORS[code]
        self.message = default_message if message is None else message
        self.code = code
        self.error_kind = error_kind
        self.stage = stage
        self.status = status if status is not None else default_status
        super().__init__(self.message)

    def envelope(self, stage: str | None = None) -> dict:
        stage = self.stage if stage is None else stage
        error = {"code": self.code, "message": self.message}
        if self.error_kind is not None:
            error["error_kind"] = self.error_kind
        if stage is not None:
            error["stage"] = stage
        return {"error": error}


class ModelsUnavailable(WorkbenchError):
    def __init__(self):
        super().__init__("option_unavailable")
        self.message = MODELS_EXTRA_MESSAGE
        self.args = (self.message,)
