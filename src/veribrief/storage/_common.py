"""Persistence rules shared by the repository adapters."""

import re
from datetime import datetime, timedelta
from hashlib import sha256
from uuid import uuid4

from veribrief.core.models import Article, DigestRun, Feedback, stable_id
from veribrief.core.text import canonical_url, normalize

Owner = str | None
OriginKey = tuple[str, str]
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", re.ASCII | re.IGNORECASE)
_URL_DETECTION_TRANSLATION = str.maketrans("", "", "\t\r\n")
_SNAPSHOT_URL_PREFIX = re.compile(
    r"(?P<special>https?|wss?|ftp):(?u:(?=\S))"
    r"|[a-z][a-z0-9+.-]*:(?=[/\\])"
    r"|(?P<network>[/\\]{2})",
    re.ASCII | re.IGNORECASE,
)
_URL_AUTHORITY_END = re.compile(r"[/\\?#]")
_SOURCE_ID_CONFLICT = "Source IDs must be unique"


def _article_metadata(
    article: Article, owner: Owner, *, trusted_owner: bool = False
) -> tuple[Owner, str, bool]:
    metadata = article.metadata
    if trusted_owner:
        value = metadata.get("owner_id", owner)
        owner = str(value) if value is not None else None
    return owner, metadata.get("origin_type", "web"), metadata.get("pinned") is True


def _content_hash(content: str) -> str:
    return sha256(normalize(content).encode("utf-8")).hexdigest()


def _article_key(article: Article, origin: str) -> OriginKey:
    if origin == "web":
        return origin, canonical_url(article.url)
    if origin not in ("paste", "upload"):
        raise ValueError("Article origin_type must be web, paste or upload")
    article.id = stable_id(origin + "\n" + normalize(article.content), "a_")
    article.url = f"veribrief://{origin}/{article.id}"
    return origin, _content_hash(article.content)


def _retention_delta(default: timedelta | None, hours: int | None) -> timedelta | None:
    if hours is not None and hours <= 0:
        raise ValueError("Retention hours must be positive")
    return default if hours is None else timedelta(hours=hours)


def _expires_at(article: Article, retention: timedelta | None) -> datetime | None:
    return article.fetched_at + retention if retention is not None and not article.is_demo else None


def _expired(expires_at: datetime | None, pinned: bool, now: datetime) -> bool:
    return expires_at is not None and expires_at <= now and not pinned


# SQL form of _expired, reused for read-time visibility and purge.
_ARTICLE_EXPIRED_SQL = "expires_at is not null and expires_at <= ? and not is_pinned"


def _run_key(run: DigestRun) -> tuple[datetime, str]:
    return run.created_at, run.run_id


def _run_metrics(run: DigestRun) -> tuple[int, int, float | None]:
    return (
        run.metrics.get("supported_claims", 0),
        run.metrics.get("contradicted_claims", 0),
        run.metrics.get("duration_ms"),
    )


def _new_feedback(run_id: str, claim_id: str, label: str, note: str | None, now: datetime) -> Feedback:
    return Feedback(id=str(uuid4()), run_id=run_id, claim_id=claim_id, label=label, note=note, created_at=now)


def _is_bare_hostname(host: str) -> bool:
    try:
        name = host.encode("idna").decode("ascii").removesuffix(".")
    except UnicodeError:
        return False
    return len(name) <= 253 and all(_HOST_LABEL.fullmatch(label) for label in name.split("."))


def _has_unsafe_url(value: object) -> bool:
    if isinstance(value, dict):
        return any(_has_unsafe_url(key) or _has_unsafe_url(entry) for key, entry in value.items())
    if isinstance(value, list):
        return any(_has_unsafe_url(entry) for entry in value)
    if not isinstance(value, str):
        return False

    text = value.translate(_URL_DETECTION_TRANSLATION).lstrip()
    prefix = _SNAPSHOT_URL_PREFIX.match(text)
    if prefix is None:
        return False
    network_path = prefix["network"] is not None
    after_prefix = text if network_path else text[prefix.end() :]
    rest = after_prefix.lstrip("/\\")
    authority = _URL_AUTHORITY_END.split(rest, maxsplit=1)[0]
    if network_path:
        return "@" in authority and not any(char.isspace() for char in authority)
    malformed_special = prefix["special"] is not None and (not authority or after_prefix != "//" + rest)
    return "@" in authority or malformed_special


def _check_snapshot_urls(run: DigestRun) -> None:
    host = run.llm_provider_host
    if (host is not None and not _is_bare_hostname(host)) or _has_unsafe_url(run.model_dump(mode="json")):
        raise ValueError("Run snapshots require a bare provider hostname and URLs without userinfo")


# shortcut: Phase 3 moves this to services.public_run(); then adapters store the already-public run and this
# function, plus its three call sites, are deleted (F-11).
def public_snapshot(run: DigestRun) -> DigestRun:
    snapshot = run.model_copy(deep=True, update={"decisions": []})
    for item in snapshot.items:
        if snapshot.status != "completed" or not snapshot.options.verify:
            item.summary = ""
        if snapshot.status != "completed":
            item.claims = []
        item.initial_claims = []
    _check_snapshot_urls(snapshot)
    return snapshot
