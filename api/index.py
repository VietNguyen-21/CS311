"""FastAPI entry point for the VeriBrief Vercel function."""

import hmac
import json
import os
import re
from collections.abc import AsyncGenerator
from contextlib import closing, contextmanager
from email.message import Message
from typing import Annotated
from uuid import UUID

from anyio import CancelScope, create_task_group, to_thread
from anyio.lowlevel import checkpoint_if_cancelled
from fastapi import Depends, FastAPI, Query, Request, Response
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
from veribrief.core.models import Feedback, Profile, ProfileSnapshot, Source
from veribrief.services import WorkbenchError, runtime
from veribrief.services.accounts import (
    PersonalProfileInput,
    PersonalSourceInput,
    RunPage,
    RunSummary,
    delete_personal_source,
    get_personal_run,
    list_personal_runs,
    list_personal_sources,
    save_personal_source,
)
from veribrief.services.auth import AuthenticatedUser, authenticate
from veribrief.services.discover import read_profiles
from veribrief.services.runtime import account_session

_BODY_CAP = 4_000_000
_FIELD = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
_SSE_HEADERS = {"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"}
_ACCOUNT_ERRORS = {
    "internal_error": "Không thể xử lý yêu cầu tài khoản.",
    "invalid_encoding": "Nội dung yêu cầu phải dùng mã hóa UTF-8.",
    "invalid_request": "Yêu cầu không hợp lệ.",
    "payload_too_large": "Nội dung yêu cầu vượt quá giới hạn cho phép.",
}


class _JSONResponse(JSONResponse):
    media_type = "application/json; charset=utf-8"


app = FastAPI(
    default_response_class=_JSONResponse, docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False
)


def _private_request(request: Request) -> bool:
    return "authorization" in request.headers or "x-llm-api-key" in request.headers


@app.exception_handler(WorkbenchError)
async def _workbench_error(request: Request, error: WorkbenchError) -> JSONResponse:
    headers = {}
    if _private_request(request) or request.url.path.startswith("/api/me/"):
        headers["Cache-Control"] = "no-store"
    if error.status == 401:
        headers["WWW-Authenticate"] = "Bearer"
    return _JSONResponse(error.envelope(), status_code=error.status, headers=headers)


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
    if request.url.path.startswith("/api/me/"):
        problem.message = _ACCOUNT_ERRORS["invalid_request"]
        if paths:
            problem.message += " Kiểm tra các trường " + ", ".join(sorted(paths)) + "."
        return await _workbench_error(request, problem)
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
    message = _ACCOUNT_ERRORS["internal_error"] if request.url.path.startswith("/api/me/") else None
    return await _workbench_error(request, WorkbenchError("internal_error", message=message))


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
    def __init__(self, session, *, private: bool = False):
        super().__init__(self._frames(), media_type="text/event-stream", headers=_SSE_HEADERS)
        if private:
            self.headers["Cache-Control"] = "no-store"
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


def _optional_user(request: Request) -> AuthenticatedUser | None:
    return authenticate(request.headers.getlist("authorization"))


def _llm_headers(request: Request) -> dict[str, str]:
    return {name: value for name, value in request.headers.items() if name.startswith("x-llm-")}


@app.get("/api/discover")
def discover(
    request: Request, response: Response, params: Annotated[services.DiscoverParams, Query()],
    user: Annotated[AuthenticatedUser | None, Depends(_optional_user)],
) -> services.DiscoverResponse:
    if _private_request(request):
        response.headers["Cache-Control"] = "no-store"
    with services.brief_session(user=user) as workbench:
        return workbench.discover(params)


@app.post("/api/retrieve")
async def retrieve(
    request: Request, response: Response, user: Annotated[AuthenticatedUser | None, Depends(_optional_user)],
) -> services.RetrieveResponse:
    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type != "application/json":
        raise WorkbenchError("unsupported_media_type", message="Use application/json for the search request.")
    query = services.RetrieveRequest.model_validate_json(_decode_json(await _body(request)))
    headers = _llm_headers(request)

    def search() -> services.RetrieveResponse:
        with services.brief_session(user=user) as workbench:
            return workbench.retrieve(query, headers)

    if _private_request(request):
        response.headers["Cache-Control"] = "no-store"
    return await to_thread.run_sync(search)


@app.post("/api/briefs/stream")
async def brief_stream(
    request: Request, user: Annotated[AuthenticatedUser | None, Depends(_optional_user)]
) -> StreamingResponse:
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
        with services.brief_session(user=user) as workbench, closing(
            workbench.stream_brief(brief, _llm_headers(request), uploads)
        ) as iterator:
            yield iterator

    return _BriefResponse(session(), private=_private_request(request))


@app.get("/api/health")
def health() -> dict:
    return services.health()


def _account_user(request: Request, response: Response) -> AuthenticatedUser:
    user = _optional_user(request)
    if user is None:
        raise WorkbenchError("unauthorized")
    response.headers["Cache-Control"] = "no-store"
    return user


_AccountUser = Annotated[AuthenticatedUser, Depends(_account_user)]


async def _account_json(request: Request) -> str:
    try:
        return _decode_json(await _body(request))
    except WorkbenchError as error:
        raise WorkbenchError(error.code, message=_ACCOUNT_ERRORS[error.code]) from None


@app.get("/api/me/profile")
def get_profile(user: _AccountUser) -> list[ProfileSnapshot]:
    with account_session(user) as repository:
        return read_profiles(repository)


@app.put("/api/me/profile")
async def put_profile(request: Request, user: _AccountUser) -> Profile:
    profile = PersonalProfileInput.model_validate_json(await _account_json(request)).to_profile()

    def save() -> None:
        with account_session(user) as repository:
            repository.upsert_profile(profile)

    await to_thread.run_sync(save)
    return profile


@app.get("/api/me/sources")
def get_sources(user: _AccountUser) -> list[Source]:
    with account_session(user) as repository:
        return list_personal_sources(repository)


@app.post("/api/me/sources", status_code=201)
async def post_source(request: Request, user: _AccountUser) -> Source:
    source = PersonalSourceInput.model_validate_json(await _account_json(request)).to_source()

    def save() -> Source:
        with account_session(user) as repository:
            return save_personal_source(repository, source)

    return await to_thread.run_sync(save)


@app.delete("/api/me/sources/{source_id}", status_code=204)
def delete_source(source_id: UUID, user: _AccountUser) -> None:
    with account_session(user) as repository:
        delete_personal_source(repository, source_id)


@app.get("/api/me/runs")
def get_runs(
    user: _AccountUser,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
) -> RunPage:
    with account_session(user) as repository:
        return list_personal_runs(repository, limit, cursor)


@app.get("/api/me/runs/{run_id}")
def get_run(run_id: str, user: _AccountUser) -> services.BriefResult | RunSummary:
    with account_session(user) as repository:
        return get_personal_run(repository, run_id)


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


@app.get("/api/corpus/stats")
def corpus_stats() -> services.CorpusStats:
    return services.corpus_stats()


@app.get("/api/dev/storage/status", response_model_exclude_unset=True)
def storage_status(response: Response) -> services.StorageStatus:
    if not services.dev_mode():
        raise WorkbenchError("not_found")
    response.headers["Cache-Control"] = "no-store"
    return services.storage_status()


@app.post("/api/dev/corpus/refresh", response_model_exclude_unset=True)
def dev_corpus_refresh() -> services.CorpusRefreshResult:
    if not services.dev_mode():
        raise WorkbenchError("not_found")
    return services.CorpusRefreshResult.model_validate(runtime.refresh_shared_corpus())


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
def get_annotations(request: Request, response: Response, run_id: str | None = None) -> list[Feedback]:
    if not services.dev_mode():
        raise WorkbenchError("not_found")
    if run_id is None:
        raise RequestValidationError([{"loc": ("query", "run_id"), "type": "missing"}])
    response.headers["Cache-Control"] = "no-store"
    with services.annotation_store(_optional_user(request)) as repository:
        return services.list_annotations(repository, run_id, workspace="dev")


@app.post("/api/dev/annotations", status_code=201)
async def post_annotation(request: Request, response: Response) -> dict[str, str]:
    if not services.dev_mode():
        raise WorkbenchError("not_found")
    entry = services.AnnotationInput.model_validate_json(_decode_json(await _body(request)))
    user = _optional_user(request)
    response.headers["Cache-Control"] = "no-store"

    def save() -> str:
        with services.annotation_store(user) as repository:
            return services.add_annotation(
                repository, entry.run_id, entry.claim_id, entry.label, entry.note, workspace="dev",
            )

    return {"id": await to_thread.run_sync(save)}


@app.get("/api/dev/metrics/adlc")
def get_adlc_metrics(
    request: Request,
    response: Response,
    group_by: str = "prompt_version",
    from_time: Annotated[str | None, Query(alias="from")] = None,
    to_time: Annotated[str | None, Query(alias="to")] = None,
) -> services.AdlcMetrics:
    if not services.dev_mode():
        raise WorkbenchError("not_found", message="Không tìm thấy tài nguyên được yêu cầu.")
    response.headers["Cache-Control"] = "no-store"
    return services.adlc_metrics(group_by, from_time, to_time, _optional_user(request))
