"""Public Workbench failures use fixed, input-independent messages."""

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
    "export_unverified": (409, "An unverified run cannot be exported."),
    "internal_error": (500, "The brief could not be generated."),
    "provider_error": (500, "The model provider could not complete the request."),
    "timeout": (500, "The brief exceeded the run deadline."),
}


class WorkbenchError(Exception):
    def __init__(self, code: str, status: int | None = None):
        default_status, self.message = _ERRORS[code]
        self.code = code
        self.status = status if status is not None else default_status
        super().__init__(self.message)

    def envelope(self, stage: str | None = None) -> dict:
        error = {"code": self.code, "message": self.message}
        if stage is not None:
            error["stage"] = stage
        return {"error": error}
