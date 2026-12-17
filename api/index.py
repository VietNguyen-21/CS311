"""FastAPI entry point for the VeriBrief Vercel function."""

import hmac
import json
import os
import re
from collections.abc import AsyncGenerator
from contextlib import closing, contextmanager
from email.message import Message
from typing import Annotated

from anyio import CancelScope, create_task_group, to_thread
from anyio.lowlevel import checkpoint_if_cancelled
from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.middleware.exceptions import ExceptionMiddleware
from starlette.requests import ClientDisconnect
from starlette.types import Message as ASGIMessage
from starlette.types import Receive, Scope, Send

import veribrief.services as services
from veribrief.core.body import BodyLimitError, check_content_length
from veribrief.core.models import Feedback
from veribrief.services import WorkbenchError

_BODY_CAP = 4_000_000
_FIELD = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
_SSE_HEADERS = {"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"}


class _JSONResponse(JSONResponse):
    media_type = "application/json; charset=utf-8"


app = FastAPI(
    default_response_class=_JSONResponse, docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False
)


@app.exception_handler(WorkbenchError)
async def _workbench_error(_request: Request, error: WorkbenchError) -> JSONResponse:
    return _JSONResponse(error.envelope(), status_code=error.status)


@app.exception_handler(services.ValidationError)
@app.exception_handler(RequestValidationError)
async def _validation_error(request: Request, error: services.ValidationError | RequestValidationError):
    paths = set()
    for issue in error.errors():
        loc = tuple(issue["loc"])
        if issue["type"] == "too_long" and (
            loc == ("inputs",) or len(loc) == 4 and loc[0] == "inputs" and isinstance(loc[1], int)
            and loc[2:] in {("paste", "articles"), ("web", "urls")}
        ):
            return await _workbench_error(request, WorkbenchError("payload_too_large"))
        if issue["type"] == "extra_forbidden":
            loc = loc[:-1]  # Extra keys are user input, even when they look like field names.
        path = ".".join(
            str(part) for part in loc if isinstance(part, int) or (isinstance(part, str) and _FIELD.fullmatch(part))
        )
        if path:
            paths.add(path)
    problem = WorkbenchError("invalid_request")
    if paths:
        problem.message += " Fields: " + ", ".join(sorted(paths)) + "."
    return await _workbench_error(request, problem)


@app.exception_handler(HTTPException)
async def _http_error(request: Request, error: HTTPException) -> JSONResponse:
    code = "not_found" if error.status_code in {404, 405} else "internal_error"
    return await _workbench_error(request, WorkbenchError(code))


@app.exception_handler(services.InvalidServiceInput)
async def _annotation_error(request: Request, error: services.InvalidServiceInput) -> JSONResponse:
    code = "not_found" if str(error) == "run not found" else "invalid_request"
    return await _workbench_error(request, WorkbenchError(code))


async def _internal_error(request: Request, _error: Exception) -> JSONResponse:
    return await _workbench_error(request, WorkbenchError("internal_error"))


# Handle unexpected route errors before Starlette's server handler can re-raise them to the host.
app.add_middleware(ExceptionMiddleware, handlers={Exception: _internal_error})


async def _body(request: Request) -> bytearray:
    lengths = request.headers.getlist("content-length")
    if len(lengths) > 1:
        raise WorkbenchError("invalid_request")
    try:
        check_content_length(lengths[0] if lengths else None, _BODY_CAP)
    except BodyLimitError as error:
        code = "payload_too_large" if error.reason == "size" else "invalid_request"
        raise WorkbenchError(code) from None
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > _BODY_CAP:
            raise WorkbenchError("payload_too_large")
        body.extend(chunk)
    return body


def _filename(part: UploadFile) -> str:
    # python-multipart strips legacy Windows paths. Preserve them for Workbench's filename validation.
    header = Message()
    header["Content-Disposition"] = part.headers["content-disposition"]
    original = header.get_param("filename", header="content-disposition")
    return original if isinstance(original, str) and "\\" in original else part.filename or ""


def _decode_json(data: bytes | bytearray) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise WorkbenchError("invalid_encoding") from None


def _multipart_error(error: MultiPartException) -> WorkbenchError:
    code = "payload_too_large" if error.message.startswith("Too many files.") else "invalid_request"
    return WorkbenchError(code)


async def _multipart(request: Request, body: bytearray) -> tuple[services.BriefRequest, list[services.UploadPart]]:
    complete = False
    request_bytes = None

    class Parser(MultiPartParser):
        def on_part_end(self) -> None:
            nonlocal request_bytes
            part = self._current_part
            if part.file is not None:
                super().on_part_end()
            elif part.field_name == "request":
                # Keep the field bytes before Starlette applies its charset fallback.
                request_bytes = part.data

        def on_end(self) -> None:
            nonlocal complete
            complete = True

    async def chunks() -> AsyncGenerator[bytes, None]:
        for offset in range(0, len(body), 65_536):
            yield bytes(body[offset:offset + 65_536])
        if not complete:
            raise MultiPartException("Missing final multipart boundary.")

    try:
        form = await Parser(request.headers, chunks(), max_files=10, max_fields=1, max_part_size=_BODY_CAP).parse()
    except MultiPartException as error:
        raise _multipart_error(error) from None
    except ValueError:
        raise WorkbenchError("invalid_request") from None
    try:
        if request_bytes is None:
            raise WorkbenchError("invalid_request")
        brief = services.BriefRequest.model_validate_json(_decode_json(request_bytes))
        uploads = [
            services.UploadPart(name, _filename(part), part.content_type or "", await part.read())
            for name, part in form.multi_items() if isinstance(part, UploadFile)
        ]
        return brief, uploads
    finally:
        with CancelScope(shield=True):
            await form.close()


class _BriefResponse(StreamingResponse):
    def __init__(self, session):
        super().__init__(self._frames(), media_type="text/event-stream", headers=_SSE_HEADERS)
        self._session = session
        self._iterator = None

    async def _frames(self) -> AsyncGenerator[str, None]:
        while True:
            with CancelScope(shield=True):
                frame = await to_thread.run_sync(next, self._iterator, None)
            await checkpoint_if_cancelled()
            if frame is None:
                return
            yield frame

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        error = None

        async def send_frame(message: ASGIMessage) -> None:
            try:
                await send(message)
            except OSError:
                raise ClientDisconnect from None

        async def stream() -> None:
            nonlocal error
            try:
                with CancelScope(shield=True):
                    self._iterator = await to_thread.run_sync(self._session.__enter__)
                await checkpoint_if_cancelled()
                await self.stream_response(send_frame)
            except ClientDisconnect:
                self._iterator.cancel()
            except Exception as exc:
                error = exc  # Preserve the original exception for FastAPI's handlers.
            finally:
                with CancelScope(shield=True):
                    if self._iterator is not None:
                        await to_thread.run_sync(self._session.__exit__, None, None, None)
                tasks.cancel_scope.cancel()

        async with create_task_group() as tasks:
            # The child owns open, pull and close even if the host task is cancelled.
            tasks.start_soon(stream)
            try:
                await self.listen_for_disconnect(receive)
            finally:
                if self._iterator is not None:
                    self._iterator.cancel()
                tasks.cancel_scope.cancel()
        if error is not None:
            raise error


@app.post("/api/briefs/stream")
async def brief_stream(request: Request) -> StreamingResponse:
    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type not in {"application/json", "multipart/form-data"}:
        raise WorkbenchError("unsupported_media_type")
    body = await _body(request)
    if media_type == "application/json":
        brief, uploads = services.BriefRequest.model_validate_json(_decode_json(body)), []
    else:
        brief, uploads = await _multipart(request, body)

    @contextmanager
    def session():
        with services.brief_session() as workbench, closing(
            workbench.stream_brief(brief, request.headers, uploads)
        ) as iterator:
            yield iterator

    return _BriefResponse(session())


@app.get("/api/health")
def health() -> dict:
    return services.health()


@app.get("/api/cron/refresh")
def cron_refresh(request: Request) -> dict:
    secret = os.environ.get("CRON_SECRET")
    if not secret:
        raise WorkbenchError("cron_unavailable")
    headers = request.headers.getlist("authorization")
    scheme, _, token = headers[0].partition(" ") if len(headers) == 1 else ("", "", "")
    if scheme.lower() != "bearer" or not hmac.compare_digest(token.encode("latin-1"), secret.encode("utf-8")):
        raise WorkbenchError("unauthorized")
    return services.refresh_shared_corpus()


@app.post("/api/byok/probe")
async def byok_probe(request: Request) -> dict:
    body = await _body(request)
    if body:
        try:
            if json.loads(_decode_json(body)) != {}:
                raise ValueError
        except (ValueError, RecursionError):
            raise WorkbenchError("invalid_request") from None
    return await to_thread.run_sync(services.Workbench(deployed=True).probe_byok, request.headers)


@app.get("/api/dev/annotations")
def get_annotations(run_id: str | None = None) -> list[Feedback]:
    if not services.dev_mode():
        raise WorkbenchError("not_found")
    if run_id is None:
        raise RequestValidationError([{"loc": ("query", "run_id"), "type": "missing"}])
    with services.annotation_store() as repository:
        return services.list_annotations(repository, run_id)


@app.post("/api/dev/annotations", status_code=201)
async def post_annotation(request: Request) -> dict[str, str]:
    if not services.dev_mode():
        raise WorkbenchError("not_found")
    entry = services.AnnotationInput.model_validate_json(_decode_json(await _body(request)))

    def save() -> str:
        with services.annotation_store() as repository:
            return services.add_annotation(repository, entry.run_id, entry.claim_id, entry.label, entry.note)

    return {"id": await to_thread.run_sync(save)}


@app.get("/api/dev/metrics/adlc")
def get_adlc_metrics(
    group_by: str = "prompt_version",
    from_time: Annotated[str | None, Query(alias="from")] = None,
    to_time: Annotated[str | None, Query(alias="to")] = None,
) -> services.AdlcMetrics:
    if not services.dev_mode():
        raise WorkbenchError("not_found", message="Không tìm thấy tài nguyên được yêu cầu.")
    return services.adlc_metrics(group_by, from_time, to_time)
