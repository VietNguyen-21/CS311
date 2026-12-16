"""Validated request and response contracts for the Workbench."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import AfterValidator, AwareDatetime, Field, field_validator, model_validator

from veribrief.core.models import (
    Claim,
    ContentKind,
    Profile,
    ProfileFilters,
    Record,
    RunOptions,
    Trace,
    stable_id,
)
from veribrief.core.text import is_safe_article_url

_Topic = Annotated[str, Field(min_length=1, max_length=100)]
OriginType = Literal["paste", "upload", "web"]
RunMode = Literal["local", "byok"]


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


class WebInput(Record):
    origin_type: Literal["web"]
    urls: list[Annotated[str, Field(max_length=2048), AfterValidator(_web_url)]] = Field(
        min_length=1, max_length=10
    )
    crawl: Literal["fetch", "llm"] = "fetch"


BriefInput = Annotated[PasteInput | UploadInput | WebInput, Field(discriminator="origin_type")]

DEV_OPTIONS = frozenset(
    {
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
    top_k: int = Field(default=10, ge=1, le=20)
    days: int = Field(default=7, ge=1, le=90)
    language: Literal["en", "vi"] = "en"
    backend: Literal["auto", "local", "llm", "cross_encoder", "jev"] = "auto"
    embedding: Literal["lsa", "sentence_transformer"] = "lsa"
    deduplicate: bool = True
    history: bool = True
    verify: bool = True
    routing: bool = True
    multi_agent: bool = True
    max_rounds: int = Field(default=2, ge=1, le=2)
    candidate_k: int = Field(default=50, ge=1, le=200)
    as_of: AwareDatetime | None = None
    dataset: Literal["demo", "live"] = "live"

    def to_run_options(self, now: datetime) -> RunOptions:
        values = self.model_dump(exclude={"language", "as_of"})
        return RunOptions(**values, as_of=self.as_of or now, translate=self.language == "vi")


class BriefRequest(Record):
    profile: ProfileInput
    inputs: list[BriefInput] = Field(min_length=1, max_length=20)
    options: BriefOptions = Field(default_factory=BriefOptions)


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
