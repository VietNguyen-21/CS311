"""Stored article selection and local scoring for Discover, Retrieve and verification."""

from collections.abc import Collection, Sequence
from datetime import datetime, timedelta
from math import ceil

from veribrief.core.models import Article, Profile, ProfileFilters, ProfileSnapshot, Source
from veribrief.core.text import is_safe_article_url, normalize
from veribrief.rag.retrieval import (
    CorpusIndex,
    allowed_for_profile,
    expand_interest,
    expanded_query,
    matched_keywords,
)
from veribrief.rag.synonyms import matched_cluster_names
from veribrief.storage.base import Repository

from .dto import DiscoverCard, DiscoverParams, DiscoverResponse, DiscoverTopic, ProfileInput, RetrieveRequest
from .errors import ValidationError, WorkbenchError

DISCOVER_DEFAULT_INTERESTS = ("llm", "rag", "ai agent", "open source", "cybersecurity")
DISCOVER_TOPICS = {
    "for_you": None,
    "all": (),
    "ai_llm": ("llm", "generative ai", "ai agent", "rag", "model evaluation", "fine tuning"),
    "systems": (
        "distributed system", "cloud computing", "serverless computing", "relational database",
        "container orchestration", "gpu",
    ),
    "security": (
        "cybersecurity", "security vulnerability", "prompt injection", "malware", "data breach",
        "software supply chain",
    ),
    "open_source": ("open source", "version control", "continuous integration", "code review"),
    "arxiv": None,
}
DISCOVER_MAX_ARTICLES = 500
RETRIEVE_CANDIDATE_K = 24
UNAVAILABLE_ARTICLES = "One or more selected articles are unavailable. Fields: article_ids."


def read_profiles(repository: Repository) -> list[ProfileSnapshot]:
    try:
        return repository.list_profiles()
    except Exception:
        raise WorkbenchError("storage_unavailable") from None


def _resolve_profile(repository: Repository, *, signed_in: bool) -> Profile:
    if signed_in:
        profiles = read_profiles(repository)
        if profiles:
            try:
                return ProfileInput.model_validate(profiles[0].model_dump()).to_profile()
            except ValidationError as error:
                fields = sorted({
                    ".".join(str(part) for part in issue["loc"] if isinstance(part, str))
                    for issue in error.errors()
                })
                raise WorkbenchError(
                    "invalid_request",
                    message=f"Hồ sơ đã lưu cần chỉnh sửa. Fields: {', '.join(fields)}.",
                ) from None
    return ProfileInput(interests=list(DISCOVER_DEFAULT_INTERESTS)).to_profile()


def _normalize_source_ids(profile: Profile, sources: Collection[Source]) -> Profile:
    allowed_ids = set(profile.filters.source_ids)
    if not allowed_ids:
        return profile
    shared = {(s.kind, s.locator): s.id for s in sources if s.shared and s.enabled}
    expanded = [
        shared[s.kind, s.locator] for s in sources
        if not s.shared and s.id in allowed_ids and (s.kind, s.locator) in shared
    ]
    filters = profile.filters.model_copy(update={"source_ids": list(dict.fromkeys(profile.filters.source_ids + expanded))})
    return profile.model_copy(update={"filters": filters})


def _eligible_articles(
    repository: Repository, profile: Profile, *, now: datetime, cutoff: datetime, topic: DiscoverTopic = "for_you",
) -> tuple[list[Article], dict[str, Source]]:
    try:
        articles = repository.articles("live")
        sources = {source.id: source for source in repository.list_sources()}
    except Exception:
        raise WorkbenchError("storage_unavailable") from None
    profile = _normalize_source_ids(profile, sources.values())
    # Stored paste and upload rows also need to pass the source allow-list.
    source_ids = set(profile.filters.source_ids)
    return [
        article for article in articles
        if not article.is_demo and article.content_kind != "demo"
        and cutoff <= article.published_at <= now
        and (topic != "arxiv" or (article.source_id in sources and sources[article.source_id].kind == "arxiv"))
        and (not source_ids or article.source_id in source_ids)
        and allowed_for_profile(article, profile)
    ], sources


def load_selected_articles(
    repository: Repository, profile: Profile, article_ids: Sequence[str], *, now: datetime, as_of: datetime, days: int,
) -> tuple[list[Article], int]:
    articles, _ = _eligible_articles(repository, profile, now=as_of, cutoff=now - timedelta(days=90))
    by_id = {article.id: article for article in articles}
    if any(article_id not in by_id or not is_safe_article_url(by_id[article_id].url) for article_id in article_ids):
        raise WorkbenchError("invalid_request", message=UNAVAILABLE_ARTICLES)
    selected = [by_id[article_id] for article_id in article_ids]
    oldest_age = ceil((now - min(article.published_at for article in selected)) / timedelta(days=1))
    return selected, min(90, max(days, oldest_age))


def _newest(article: Article) -> tuple[float, str]:
    return -article.published_at.timestamp(), article.id


def _pool(
    repository: Repository, profile: Profile, now: datetime, days: int, topic: DiscoverTopic,
) -> tuple[list[Article], dict[str, Source], int]:
    articles, sources = _eligible_articles(repository, profile, now=now, cutoff=now - timedelta(days=days), topic=topic)
    return sorted(articles, key=_newest)[:DISCOVER_MAX_ARTICLES], sources, len(articles)


def _topic_profile(profile: Profile, topic: DiscoverTopic) -> Profile:
    interests = DISCOVER_TOPICS[topic]
    return profile.model_copy(update={"interests": list(interests)}) if interests else profile


def normalized_scores(index: CorpusIndex, query: str) -> dict[str, float]:
    hits = index.search(query, len(index.articles))
    if not hits:
        return {}
    best = hits[0]["score"]
    return {hit["article_id"]: hit["score"] / best for hit in hits}


def _card(
    article: Article, source: Source | None, *, score: float | None, keywords: list[str],
) -> DiscoverCard:
    excerpt = normalize(article.content)
    if len(excerpt) > 300:
        lead = excerpt[:299]
        if excerpt[299] != " ":
            lead = lead.rpartition(" ")[0] or lead
        excerpt = lead.rstrip() + "…"
    return DiscoverCard(
        article_id=article.id, title=article.title, url=article.url, source=article.source,
        source_kind=source.kind if source is not None else None, origin_type=article.origin_type,
        published_at=article.published_at, excerpt=excerpt, language=article.language, content_kind=article.content_kind,
        score=score, match_tier=None if score is None else "in_profile" if keywords else "filter_fill",
        matched_keywords=keywords, matched_clusters=matched_cluster_names(keywords),
    )


def discover(
    repository: Repository, params: DiscoverParams, *, now: datetime, signed_in: bool = False,
) -> DiscoverResponse:
    if params.model_fields_set & {"interest", "exclude", "source_id", "language", "content_kind"}:
        profile = ProfileInput(
            interests=params.interest or list(DISCOVER_DEFAULT_INTERESTS), excluded_topics=params.exclude,
            filters=ProfileFilters(
                source_ids=params.source_id, languages=params.language, content_kinds=params.content_kind,
            ),
        ).to_profile()
    else:
        profile = _resolve_profile(repository, signed_in=signed_in)
    profile = _topic_profile(profile, params.topic)
    articles, sources, total = _pool(repository, profile, now, params.days, params.topic)
    if params.topic == "all":
        items = [
            _card(article, sources.get(article.source_id), score=None, keywords=[])
            for article in articles[:params.limit]
        ]
    else:
        index = CorpusIndex(articles, lead_only=True)
        scores = {
            article_id: round(score, 4)
            for article_id, score in normalized_scores(index, expanded_query(profile)).items()
        }
        items = []
        fill = []
        for article in sorted(articles, key=lambda a: (-scores.get(a.id, 0), *_newest(a))):
            keywords = matched_keywords(article, profile)
            if not keywords:
                fill.append(article)
                continue
            items.append(_card(article, sources.get(article.source_id), score=scores.get(article.id, 0), keywords=keywords))
            if len(items) == params.limit:
                break
        items.extend(
            _card(article, sources.get(article.source_id), score=scores.get(article.id, 0), keywords=[])
            for article in sorted(fill, key=_newest)[:params.limit - len(items)]
        )
    return DiscoverResponse(generated_at=now, topic=params.topic, items=items, total=total)


def retrieve_candidates(
    repository: Repository, request: RetrieveRequest, *, now: datetime, signed_in: bool = False,
) -> tuple[Profile, list[Article], list[DiscoverCard]]:
    profile = request.profile.to_profile() if request.profile else _resolve_profile(repository, signed_in=signed_in)
    profile = _topic_profile(profile, request.topic)
    articles, sources, _ = _pool(repository, profile, now, request.options.days, request.topic)
    index = CorpusIndex(articles, lead_only=True)
    query = request.query
    query_scores = normalized_scores(index, " ".join(expand_interest(query)))
    if not query_scores:
        return profile, [], []
    all_topics = request.topic == "all"
    profile_scores = {} if all_topics else normalized_scores(index, expanded_query(profile))
    local_scores = {
        article_id: round(q if all_topics else 0.8 * q + 0.2 * profile_scores.get(article_id, 0), 4)
        for article_id, q in query_scores.items()
    }
    candidates = sorted(
        (article for article in articles if article.id in query_scores),
        key=lambda a: (-local_scores[a.id], *_newest(a)),
    )[:max(20, min(RETRIEVE_CANDIDATE_K, 30))]
    match_profile = profile.model_copy(update={"interests": [query] if all_topics else [query, *profile.interests][:30]})
    cards = [
        _card(article, sources.get(article.source_id), score=local_scores[article.id],
              keywords=matched_keywords(article, match_profile))
        for article in candidates
    ]
    return profile, candidates, cards
