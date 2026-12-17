"""Project gated runs and their citations into the service result contract."""

from collections.abc import Callable, Sequence

from veribrief.core.models import Article, Claim, DigestRun, public_run
from veribrief.core.text import sentences, suspicious
from veribrief.rag.decisions import validate_evidence

from .dto import BriefResult, ClaimView, DigestItemView, RunMode, SourceSentence, SourceView
from .errors import WorkbenchError
from .export import markdown_for_result


def _evidence_valid(claim: Claim, articles: dict[str, Article], allow_expired: bool) -> bool:
    if not allow_expired:
        return validate_evidence(claim, articles)
    # History snapshots keep their verified quotes after the source TTL expires.
    present = [e for e in claim.evidence if e.article_id in articles]
    return (
        bool(claim.evidence)
        and all(not suspicious(e.quote) for e in claim.evidence)
        and (not present or validate_evidence(claim.model_copy(update={"evidence": present}), articles))
    )


def _source(article_id: str, article: Article | None, fallback: dict) -> SourceView:
    if article is None:
        return SourceView(
            article_id=article_id,
            title=fallback.get("title"),
            url=fallback.get("url", ""),
            source=fallback.get("source"),
            origin_type=fallback.get("origin_type"),
            published_at=fallback.get("published_at"),
            content_kind=fallback.get("content_kind"),
            source_sentences=[],
            source_expired=True,
        )
    return SourceView(
        article_id=article_id,
        title=article.title,
        url=article.url,
        source=article.source,
        origin_type=article.origin_type,
        published_at=article.published_at,
        content_kind=article.content_kind,
        source_sentences=[
            SourceSentence(sentence_id=i, text=s) for i, s in enumerate(sentences(article.content))
        ],
        source_expired=False,
    )


def publish(run: DigestRun, articles: Sequence[Article], *, allow_expired: bool = False) -> DigestRun:
    """Return the gated snapshot used for both persistence and rendering."""
    snapshot = public_run(run)
    if snapshot.status != "completed":
        raise WorkbenchError("invalid_request")
    by_id = {article.id: article for article in articles}
    verified = snapshot.options.verify
    for item in snapshot.items:
        claims = [
            claim
            for claim in item.claims
            if (
                verified
                and claim.verdict == "supported"
                and not suspicious(claim.text)
                and _evidence_valid(claim, by_id, allow_expired)
            )
            or (not verified and (not claim.evidence or _evidence_valid(claim, by_id, allow_expired)))
        ]
        item.contradicted_claims = [
            claim
            for claim in item.contradicted_claims
            if claim.verdict == "contradicted"
            and not suspicious(claim.text)
            and _evidence_valid(claim, by_id, allow_expired)
        ]
        summary = " ".join(claim.text for claim in claims) if verified else ""
        if not verified or item.claims != claims or item.summary != summary:
            item.translation = ""
        item.summary = summary
        item.claims = claims
        item.status = ("source_checked" if claims else "withheld") if verified else "unverified"
    return snapshot


def result_from_published(
    snapshot: DigestRun,
    articles: Sequence[Article],
    *,
    run_mode: RunMode,
    redact_source: Callable[[SourceView], SourceView] | None = None,
) -> BriefResult:
    """Format the published snapshot and its source text into the wire DTO."""
    by_id = {article.id: article for article in articles}
    references: dict[str, dict] = {}
    items: list[DigestItemView] = []
    for item in snapshot.items:
        item_data = item.model_dump(exclude={"initial_claims", "claims", "contradicted_claims"})
        claims = [ClaimView(**claim.model_dump(), published=snapshot.options.verify) for claim in item.claims]
        contradicted = [
            ClaimView(**claim.model_dump(), published=False) for claim in item.contradicted_claims
        ]
        items.append(DigestItemView(**item_data, claims=claims, contradicted_claims=contradicted))
        for article_id in item.article_ids:
            references.setdefault(article_id, {})
        if item.article_ids:
            origin_type = (
                item.url.split("://", 1)[-1].split("/", 1)[0]
                if item.url.startswith("veribrief://")
                else "web"
            )
            references[item.article_ids[0]].update(
                title=item.title,
                url=item.url,
                source=item.source,
                origin_type=origin_type,
                published_at=item.published_at,
                content_kind=item.content_kind,
            )
        for claim in claims + contradicted:
            for evidence in claim.evidence:
                references.setdefault(evidence.article_id, {}).setdefault("url", evidence.url)
    sources = []
    for aid, fallback in references.items():
        article = by_id.get(aid)
        source = _source(aid, article, fallback)
        sources.append(redact_source(source) if redact_source is not None and article is not None else source)
    result = BriefResult(
        run_id=snapshot.run_id,
        created_at=snapshot.created_at,
        status="completed",
        verified=snapshot.options.verify,
        workspace=snapshot.workspace,
        run_mode=run_mode,
        backend=snapshot.backend,
        verification_backend=snapshot.verification_backend,
        profile=snapshot.profile,
        items=items,
        sources=sources,
        warnings=snapshot.warnings,
        metrics=snapshot.metrics,
        trace=snapshot.trace,
    )
    return result.model_copy(update={"export_markdown": markdown_for_result(result)})


def brief_result(
    run: DigestRun, articles: Sequence[Article], *, run_mode: RunMode, allow_expired: bool = False
) -> BriefResult:
    return result_from_published(
        publish(run, articles, allow_expired=allow_expired), articles, run_mode=run_mode
    )
