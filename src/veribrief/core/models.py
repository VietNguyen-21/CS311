"""Validated contracts shared by decision backends and the RAG graph."""

from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    field_validator,
    model_serializer,
)

from .text import normalize


def utcnow() -> datetime:
    return datetime.now(UTC)


def stable_id(text: str, prefix: str = "") -> str:
    return prefix + hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def local_article_identity(origin: Literal["paste", "upload"], content: str) -> tuple[str, str]:
    article_id = stable_id(f"{origin}\n{normalize(content)}", "a_")
    return article_id, f"veribrief://{origin}/{article_id}"


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid")


ProfileContentKind = Literal["full_text", "abstract", "feed_summary", "release_notes"]
ContentKind = ProfileContentKind | Literal["demo"]

PROFILE_TOPIC_LIMIT = 30
PROFILE_TOPIC_LENGTH = 100
PROFILE_SOURCE_LIMIT = 50
PROFILE_LANGUAGE_LIMIT = 50
ProfileTopic = Annotated[str, Field(min_length=1, max_length=PROFILE_TOPIC_LENGTH)]
ProfileTopics = Annotated[list[ProfileTopic], Field(max_length=PROFILE_TOPIC_LIMIT)]
ProfileSourceIds = Annotated[list[str], Field(max_length=PROFILE_SOURCE_LIMIT)]
ProfileLanguages = Annotated[list[str], Field(max_length=PROFILE_LANGUAGE_LIMIT)]


def _unique_content_kinds(kinds: list[ProfileContentKind]) -> list[ProfileContentKind]:
    return list(dict.fromkeys(kinds))


ProfileContentKinds = Annotated[list[ProfileContentKind], AfterValidator(_unique_content_kinds)]


def _aware_time(value: datetime) -> datetime:
    if value.utcoffset() is None:
        raise ValueError("A timezone is required; naive timestamps are ambiguous")
    return value.astimezone(UTC)


_AwareDatetime = Annotated[datetime, AfterValidator(_aware_time)]


class Article(Record):
    id: str
    url: str
    title: str = Field(min_length=1)
    source: str
    published_at: _AwareDatetime
    fetched_at: _AwareDatetime = Field(default_factory=utcnow)
    content: str = Field(min_length=30)
    content_kind: ContentKind = "full_text"
    is_demo: bool = False
    origin_type: Literal["upload", "paste", "web"] = "web"
    is_pinned: bool = False
    source_id: str | None = None
    language: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ProfileFilterSnapshot(Record):
    """Stored filters in their original order, including duplicates."""

    model_config = ConfigDict(revalidate_instances="subclass-instances")

    source_ids: list[str] = Field(default_factory=list)
    content_kinds: list[ContentKind] = Field(default_factory=list)
    languages: list[str] = Field(default_factory=list)


class ProfileFilters(ProfileFilterSnapshot):
    source_ids: ProfileSourceIds = Field(default_factory=list)
    content_kinds: ProfileContentKinds = Field(default_factory=list)
    languages: ProfileLanguages = Field(default_factory=list)


class ProfileSnapshot(Record):
    model_config = ConfigDict(revalidate_instances="subclass-instances")

    id: str
    name: str
    interests: list[str]
    excluded_topics: list[str] = Field(default_factory=list)
    description: str = ""
    filters: ProfileFilterSnapshot = Field(default_factory=ProfileFilterSnapshot)

    @property
    def query(self) -> str:
        return ". ".join(self.interests + ([self.description] if self.description else []))


class Profile(ProfileSnapshot):
    name: str = Field(min_length=1, max_length=100)
    interests: list[str] = Field(min_length=1, max_length=PROFILE_TOPIC_LIMIT)
    excluded_topics: list[str] = Field(default_factory=list, max_length=PROFILE_TOPIC_LIMIT)
    filters: ProfileFilters = Field(default_factory=ProfileFilters)


SOURCE_ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"


def is_source_id(value: str) -> bool:
    return re.fullmatch(SOURCE_ID_PATTERN, value) is not None


class Source(Record):
    id: str = Field(pattern=SOURCE_ID_PATTERN)
    kind: Literal["rss", "github", "arxiv", "web"]
    locator: str
    retention_hours: int | None = Field(default=None, gt=0)
    name: str = ""
    enabled: bool = True
    shared: bool = False


class Feedback(Record):
    id: str
    run_id: str
    claim_id: str
    label: Literal["correct", "incorrect", "unsure"]
    note: str | None = None
    created_at: datetime


class CrawlEntry(Record):
    url: str
    status_code: int
    etag: str | None = None
    last_modified: str | None = None
    content_hash: str | None = None
    fetched_at: _AwareDatetime
    expires_at: _AwareDatetime


Verdict = Literal["supported", "contradicted", "not_mentioned", "unclear"]


class Evidence(Record):
    article_id: str
    sentence_id: int = Field(ge=0)
    quote: str = Field(min_length=1)
    url: str


class Claim(Record):
    id: str
    text: str = Field(min_length=1)
    verdict: Verdict = "unclear"
    confidence: float = Field(default=0, ge=0, le=1)
    reason: str = "Not yet evaluated"
    evidence: list[Evidence] = Field(default_factory=list)
    verifier: str = "pending"


class DigestItem(Record):
    id: str
    title: str
    article_ids: list[str]
    url: str
    source: str
    published_at: datetime
    content_kind: str
    rank_score: float
    ranking_reason: str
    summary: str = ""
    initial_claims: list[Claim] = Field(default_factory=list)
    claims: list[Claim] = Field(default_factory=list)
    contradicted_claims: list[Claim] = Field(default_factory=list)
    match_tier: Literal["in_profile", "filter_fill"] = "in_profile"
    matched_keywords: list[str] = Field(default_factory=list)
    background: list[dict[str, Any]] = Field(default_factory=list)
    what_changed: str = ""
    translation: str = ""
    status: str = "draft"


class RunOptions(Record):
    dataset: Literal["demo", "live"] = "demo"
    mode: Literal["auto", "demo", "live"] = "auto"
    backend: Literal["auto", "local", "llm", "cross_encoder", "jev"] = "auto"
    embedding: Literal["lsa", "sentence_transformer"] = "lsa"
    top_k: int = Field(default=10, ge=1, le=20)
    candidate_k: int = Field(default=50, ge=1, le=200)
    days: int = Field(default=7, ge=1, le=90)
    as_of: datetime | None = None
    deduplicate: bool = True
    history: bool = True
    verify: bool = True
    routing: bool = True
    multi_agent: bool = True
    translate: bool = False
    max_rounds: int = Field(default=2, ge=1, le=2)

    @field_validator("as_of")
    @classmethod
    def aware_as_of(cls, value: datetime | None) -> datetime | None:
        if value is not None:
            if value.tzinfo is None:
                raise ValueError("as_of must have a timezone")
            return value.astimezone(UTC)
        return value


class Usage(Record):
    stage: str
    provider: str
    model: str
    input_tokens: int | None = None
    output_tokens: int | None = None
    cost_usd: float | None = None
    duration_ms: float
    cached: bool = False


class Trace(Record):
    stage: str
    status: str
    message: str
    duration_ms: float
    timestamp: datetime = Field(default_factory=utcnow)
    code: str | None = None
    error_kind: str | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler: SerializerFunctionWrapHandler):
        fields = handler(self)
        for key in ("code", "error_kind"):
            if fields.get(key) is None:
                fields.pop(key, None)
        return fields


RunWorkspace = Literal["user", "dev"]


class DigestRun(Record):
    run_id: str
    created_at: datetime = Field(default_factory=utcnow)
    profile: ProfileSnapshot
    options: RunOptions
    workspace: RunWorkspace | None = None
    status: str = "running"
    mode: str
    backend: str
    verification_backend: str
    prompt_version: str
    pipeline_version: str
    llm_provider_host: str | None = None
    llm_model: str | None = None
    items: list[DigestItem] = Field(default_factory=list)
    trace: list[Trace] = Field(default_factory=list)
    usage: list[Usage] = Field(default_factory=list)
    decisions: list[dict[str, Any]] = Field(default_factory=list)
    metrics: dict[str, Any] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
    error: str | None = None


def public_run(run: DigestRun) -> DigestRun:
    """Pure public projection of a run: drop decisions/initial_claims, clear
    summaries/claims per status/verify. Phase 3 services calls this before
    saving; storage adapters add only the snapshot URL check on top."""
    snapshot = run.model_copy(deep=True, update={"decisions": []})
    for item in snapshot.items:
        if snapshot.status != "completed" or not snapshot.options.verify:
            item.summary = ""
        if snapshot.status != "completed":
            item.claims = []
        item.initial_claims = []
    return snapshot
