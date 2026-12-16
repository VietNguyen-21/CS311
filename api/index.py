"""FastAPI entry point for the VeriBrief Vercel function."""

import re
from collections.abc import AsyncGenerator
from contextlib import ExitStack
from email.message import Message

from anyio import CancelScope, to_thread
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.middleware.exceptions import ExceptionMiddleware
from starlette.requests import ClientDisconnect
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
        loc = issue["loc"]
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
    try:
        check_content_length(request.headers.get("content-length"), _BODY_CAP)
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


async def _multipart(request: Request, body: bytearray) -> tuple[services.BriefRequest, list[services.UploadPart]]:
    complete = False

    class Parser(MultiPartParser):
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
        code = "payload_too_large" if error.message.startswith("Too many files.") else "invalid_request"
        raise WorkbenchError(code) from None
    except ValueError:
        raise WorkbenchError("invalid_request") from None
    try:
        fields = [(name, value) for name, value in form.multi_items() if isinstance(value, str)]
        if not fields or fields[0][0] != "request":
            raise WorkbenchError("invalid_request")
        brief = services.BriefRequest.model_validate_json(fields[0][1])
        uploads = [
            services.UploadPart(name, _filename(part), part.content_type or "", await part.read())
            for name, part in form.multi_items() if isinstance(part, UploadFile)
        ]
        return brief, uploads
    finally:
        with CancelScope(shield=True):
            await form.close()


async def _close(stack: ExitStack) -> None:
    with CancelScope(shield=True):
        await to_thread.run_sync(stack.close)


class _BriefResponse(StreamingResponse):
    def __init__(self, frames: AsyncGenerator[str, None], stack: ExitStack):
        super().__init__(frames, media_type="text/event-stream", headers=_SSE_HEADERS)
        self._frames = frames
        self._stack = stack

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except ClientDisconnect:
            pass
        finally:
            # Sending can fail while the generator is suspended at yield or before its first pull.
            with CancelScope(shield=True):
                try:
                    await self._frames.aclose()
                finally:
                    await _close(self._stack)


@app.post("/api/briefs/stream")
async def brief_stream(request: Request) -> StreamingResponse:
    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type not in {"application/json", "multipart/form-data"}:
        raise WorkbenchError("unsupported_media_type")
    body = await _body(request)
    if media_type == "application/json":
        brief, uploads = services.BriefRequest.model_validate_json(body), []
    else:
        brief, uploads = await _multipart(request, body)

    stack = ExitStack()

    def open_stream():
        workbench = stack.enter_context(services.brief_session())
        iterator = workbench.stream_brief(brief, request.headers, uploads)
        stack.callback(iterator.close)
        return iterator

    async def frames() -> AsyncGenerator[str, None]:
        try:
            while not await request.is_disconnected():
                frame = await to_thread.run_sync(next, iterator, None)
                if frame is None:
                    break
                yield frame
        finally:
            await _close(stack)

    try:
        iterator = await to_thread.run_sync(open_stream)
        return _BriefResponse(frames(), stack)
    except BaseException:
        await _close(stack)
        raise


@app.get("/api/health")
def health() -> dict:
    return services.health()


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
    entry = services.AnnotationInput.model_validate_json(await _body(request))

    def save() -> str:
        with services.annotation_store() as repository:
            return services.add_annotation(repository, entry.run_id, entry.claim_id, entry.label, entry.note)

    return {"id": await to_thread.run_sync(save)}
