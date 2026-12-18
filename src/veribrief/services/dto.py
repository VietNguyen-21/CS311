"""Validated request and response contracts for the Workbench."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import (
    AfterValidator,
    AwareDatetime,
    Field,
    SerializerFunctionWrapHandler,
    field_validator,
    model_serializer,
    model_validator,
)

from veribrief.core.config import LLMProvider, is_server_model_id
from veribrief.core.models import (
    Claim,
    ContentKind,
    Profile,
    ProfileFilters,
    Record,
    RunOptions,
    Source,
    Trace,
    stable_id,
)
from veribrief.core.text import is_safe_article_url, normalize
from veribrief.ingestion.sources import source_url
from veribrief.rag.synonyms import matched_cluster_names
from veribrief.storage.base import SourceCoverage

from .errors import WorkbenchError

_Topic = Annotated[str, Field(min_length=1, max_length=100)]
ArticleId = Annotated[str, Field(min_length=1, max_length=100)]
OriginType = Literal["paste", "upload", "web"]
RunMode = Literal["local", "byok"]
DiscoverTopic = Literal["for_you", "all", "ai_llm", "systems", "security", "open_source", "arxiv"]
MatchTier = Literal["in_profile", "filter_fill"]
StorageBackend = Literal["memory", "sqlite", "supabase"]
KeyStatus = Literal["configured", "missing"]


class CorpusStats(Record):
    storage_backend: StorageBackend
    generated_at: datetime
    sources: list[SourceCoverage]


class TableCounts(Record):
    articles: int
    sources: int
    runs: int
    crawl_cache: int
    feedback: int
    profiles: int


class ServerKeysStatus(Record):
    gemini: KeyStatus
    groq: KeyStatus
    openai: KeyStatus
    cron_secret: KeyStatus
    service_role: KeyStatus


class StorageDeployment(Record):
    storage_backend: StorageBackend
    db_configured: bool
    supabase_host: str | None
    pooler_port: int | None
    transaction_pooler: bool
    auth_enabled: bool
    public_supabase_url: str | None
    server_keys_status: ServerKeysStatus


class StorageStatus(Record):
    coverage: CorpusStats | None
    tables: TableCounts | None
    deployment: StorageDeployment
    storage_status: Literal["unavailable"] | None = None


class CorpusRefreshError(Record):
    source_id: str
    code: str


class CorpusRefreshResult(Record):
    fetched: int
    inserted: int
    updated: int
    purged: int
    errors: list[CorpusRefreshError]
    errors_count: int
    duration_ms: float
    partial: bool | None = None


class ProfileInput(Record):
    id: str | None = None
    name: str = Field(default="My brief", min_length=1, max_length=100)
    interests: list[_Topic] = Field(min_length=1, max_length=30)
    excluded_topics: list[_Topic] = Field(default_factory=list, max_length=30)
    description: str = Field(default="", max_length=1000)
    filters: ProfileFilters = Field(default_factory=ProfileFilters)

    @field_validator("filters")
    @classmethod
    def exclude_demo(cls, value: ProfileFilters) -> ProfileFilters:
        if "demo" in value.content_kinds:
            raise ValueError("Demo is not a profile content kind")
        return value

    def to_profile(self) -> Profile:
        values = self.model_dump(exclude={"id"})
        profile_id = self.id if self.id is not None else stable_id(self.model_dump_json(exclude={"id"}), "p_")
        return Profile(id=profile_id, **values)


class PastedArticleInput(Record):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    content: str = Field(max_length=200_000)
    published_at: AwareDatetime | None = None


class PasteInput(Record):
    origin_type: Literal["paste"]
    text: str | None = Field(default=None, max_length=200_000)
    articles: list[PastedArticleInput] | None = Field(default=None, min_length=1, max_length=50)

    @model_validator(mode="after")
    def exactly_one(self) -> Self:
        if (self.text is None) == (self.articles is None):
            raise ValueError("Paste needs either text or articles")
        return self


class UploadInput(Record):
    origin_type: Literal["upload"]
    file_field: str = Field(min_length=1)


def _web_url(value: str) -> str:
    if not is_safe_article_url(value) or urlsplit(value).scheme not in {"http", "https"}:
        raise ValueError("Expected an HTTP(S) URL")
    return value


class WebSourceInput(Record):
    kind: Literal["rss", "arxiv", "github", "web"]
    locator: str
    name: str = ""

    @model_validator(mode="after")
    def valid_locator(self) -> Self:
        source_url(self.to_source())
        return self

    def to_source(self) -> Source:
        source_id = stable_id(f"{self.kind}\n{self.locator}", "s_")
        return Source(id=source_id, kind=self.kind, locator=self.locator, name=self.name)


MAX_WEB_SOURCES = 10


class WebInput(Record):
    origin_type: Literal["web"]
    urls: list[Annotated[str, Field(max_length=2048), AfterValidator(_web_url)]] | None = Field(
        default=None, min_length=1, max_length=10
    )
    sources: list[WebSourceInput] | None = Field(default=None, min_length=1, max_length=MAX_WEB_SOURCES)
    crawl: Literal["fetch", "llm"] = "fetch"
    respect_robots: bool = True

    @model_validator(mode="after")
    def valid_crawl_input(self) -> Self:
        if (self.urls is None) == (self.sources is None) or {"urls", "sources"} <= self.model_fields_set:
            raise ValueError("Web input needs either URLs or sources")
        if self.sources is not None and self.crawl != "fetch":
            raise ValueError("Followed sources require fetch crawl")
        return self

    @model_serializer(mode="wrap")
    def serialize_crawl_input(self, handler: SerializerFunctionWrapHandler) -> dict:
        values = handler(self)
        values.pop("urls" if self.urls is None else "sources", None)
        return values


BriefInput = Annotated[PasteInput | UploadInput | WebInput, Field(discriminator="origin_type")]

DEV_OPTIONS = frozenset(
    {
        "provider",
        "model",
        "backend",
        "embedding",
        "deduplicate",
        "history",
        "verify",
        "routing",
        "multi_agent",
        "max_rounds",
        "candidate_k",
        "as_of",
        "dataset",
    }
)


class BriefOptions(Record):
    top_k: int = Field(default=5, ge=1, le=20)
    days: int = Field(default=7, ge=1, le=90)
    language: Literal["en", "vi"] = "en"
    provider: LLMProvider | None = None
    model: str | None = None
    backend: Literal["auto", "local", "llm", "cross_encoder", "jev"] = "auto"
    embedding: Literal["lsa", "sentence_transformer"] = "lsa"
    deduplicate: bool = True
    history: bool = True
    verify: bool = True
    routing: bool = True
    multi_agent: bool = False
    max_rounds: int = Field(default=1, ge=1, le=2)
    candidate_k: int = Field(default=50, ge=1, le=200)
    as_of: AwareDatetime | None = None
    dataset: Literal["demo", "live"] = "live"

    @field_validator("model")
    @classmethod
    def valid_model(cls, value: str | None) -> str | None:
        if value is not None and not is_server_model_id(value):
            raise ValueError("Expected a valid LLM model ID")
        return value

    def to_run_options(self, now: datetime) -> RunOptions:
        values = self.model_dump(exclude={"language", "as_of", "provider", "model"})
        return RunOptions(**values, as_of=self.as_of or now, translate=self.language == "vi")


class BriefRequest(Record):
    profile: ProfileInput
    inputs: list[BriefInput] = Field(default_factory=list, max_length=20)
    article_ids: list[ArticleId] = Field(default_factory=list, min_length=1, max_length=10)
    options: BriefOptions = Field(default_factory=BriefOptions)
    workspace: Literal["user", "dev"] = "user"

    @field_validator("article_ids")
    @classmethod
    def unique_article_ids(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Article IDs must be unique")
        return value

    @model_validator(mode="after")
    def valid_selection(self) -> Self:
        if not self.inputs and not self.article_ids:
            raise WorkbenchError("invalid_request", message="Provide inputs or article IDs. Fields: inputs, article_ids.")
        if self.article_ids and self.options.dataset == "demo":
            raise WorkbenchError("invalid_request", message="Article IDs require live data. Fields: article_ids.")
        return self

    @model_serializer(mode="wrap")
    def serialize(self, handler: SerializerFunctionWrapHandler) -> dict:
        values = handler(self)
        if not self.article_ids:
            values.pop("article_ids", None)
        return values


class DiscoverParams(Record):
    topic: DiscoverTopic = "for_you"
    days: int = Field(default=7, ge=1, le=90)
    limit: int = Field(default=30, ge=1, le=60)
    interest: list[_Topic] = Field(default_factory=list, max_length=30)
    exclude: list[_Topic] = Field(default_factory=list, max_length=30)
    source_id: list[str] = Field(default_factory=list, max_length=50)
    language: list[str] = Field(default_factory=list, max_length=10)
    content_kind: list[Literal["full_text", "abstract", "feed_summary", "release_notes"]] = Field(
        default_factory=list, max_length=4,
    )


class DiscoverCard(Record):
    article_id: str
    title: str
    url: str
    source: str
    source_kind: Literal["rss", "github", "arxiv", "web"] | None
    origin_type: OriginType
    published_at: AwareDatetime
    excerpt: str
    language: str | None
    content_kind: ContentKind
    score: float | None
    match_tier: MatchTier | None
    matched_keywords: list[str]
    matched_clusters: list[str]


class DiscoverResponse(Record):
    generated_at: AwareDatetime
    topic: DiscoverTopic
    items: list[DiscoverCard]
    total: int


class RetrieveOptions(Record):
    days: int = Field(default=7, ge=1, le=90, strict=True)
    limit: int = Field(default=10, ge=1, le=30, strict=True)


class RetrieveRequest(Record):
    query: str = Field(min_length=1, max_length=500)
    profile: ProfileInput | None = None
    topic: DiscoverTopic = "for_you"
    options: RetrieveOptions = Field(default_factory=RetrieveOptions)

    @field_validator("query")
    @classmethod
    def normalize_query(cls, value: str) -> str:
        if not (query := normalize(value)):
            raise ValueError("Query must not be blank")
        return query


class RetrieveHit(DiscoverCard):
    reason: str
    local_score: float
    rerank_score: float | None


class RetrieveResponse(Record):
    query: str
    run_mode: RunMode
    reranked: bool
    candidates_considered: int
    items: list[RetrieveHit]


class AnnotationInput(Record):
    run_id: str
    claim_id: str
    label: Literal["correct", "incorrect", "unsure"]
    note: str | None = Field(default=None, max_length=2000)


class ClaimView(Claim):
    published: bool


class DigestItemView(Record):
    id: str
    title: str
    article_ids: list[str]
    url: str
    source: str
    published_at: datetime
    content_kind: str
    rank_score: float
    ranking_reason: str
    summary: str
    claims: list[ClaimView]
    contradicted_claims: list[ClaimView]
    match_tier: Literal["in_profile", "filter_fill"]
    matched_keywords: list[str]
    matched_clusters: list[str] = Field(
        default_factory=lambda data: matched_cluster_names(data.get("matched_keywords", []))
    )
    background: list[dict]
    what_changed: str
    translation: str
    status: str


class SourceSentence(Record):
    sentence_id: int = Field(ge=0)
    text: str


class SourceView(Record):
    article_id: str
    title: str | None
    url: str
    source: str | None
    origin_type: OriginType | None
    published_at: AwareDatetime | None
    content_kind: ContentKind | None
    source_sentences: list[SourceSentence]
    source_expired: bool


class BriefResult(Record):
    run_id: str
    created_at: AwareDatetime
    status: Literal["completed"]
    verified: bool
    workspace: Literal["user", "dev"] | None = None
    run_mode: RunMode
    backend: str
    verification_backend: str
    profile: Profile
    items: list[DigestItemView]
    sources: list[SourceView]
    warnings: list[str]
    metrics: dict
    trace: list[Trace]
    export_markdown: str = ""
