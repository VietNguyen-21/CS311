"""The only brief exporter: published claims with citations, nothing else."""

from __future__ import annotations

from urllib.parse import urlsplit

from .dto import BriefResult, ClaimView, DigestItemView
from .errors import WorkbenchError

_ESCAPED = "\\`*[]()<>#|~"


def _escape(text: str) -> str:
    """Collapse whitespace and backslash-escape Markdown/HTML-significant chars."""
    flat = " ".join(str(text).split())
    return "".join(f"\\{char}" if char in _ESCAPED else char for char in flat)


def _is_web_url(url: str) -> bool:
    parts = urlsplit(url)
    return parts.scheme in {"http", "https"} and bool(parts.hostname)


def _link_destination(url: str) -> str:
    return url.replace("\\", "%5C").replace(" ", "%20").replace("(", "%28").replace(")", "%29")


def _is_unverified(result: BriefResult) -> bool:
    if any(item.status == "unverified" for item in result.items):
        return True
    claims = [claim for item in result.items for claim in item.claims]
    if bool(claims) and not any(claim.published for claim in claims):
        # An explicit "withheld" label marks a verified run with no published
        # claims, not a verify=False run.
        return not any(item.status == "withheld" for item in result.items)
    return False


def _plain_label(item: DigestItemView, result: BriefResult, article_id: str) -> str:
    for source in result.sources:
        if source.article_id == article_id and source.source:
            return _escape(source.source)
    return _escape(item.source) or "Internal source"


def _citation_lines(item: DigestItemView, result: BriefResult, claim: ClaimView) -> list[str]:
    lines = []
    for number, evidence in enumerate(claim.evidence, start=1):
        if _is_web_url(evidence.url):
            url_text = evidence.url
        else:
            url_text = _plain_label(item, result, evidence.article_id)
        lines.append(
            f'   - Citation {number}: article_id: {_escape(evidence.article_id)}, '
            f"sentence_id: {evidence.sentence_id}, url: {url_text}, "
            f'quote: "{_escape(evidence.quote)}"'
        )
    return lines


def _render_markdown(result: BriefResult) -> str:
    lines = [
        f"# VeriBrief Brief — {_escape(result.profile.name)}",
        "",
        f"- Run ID: {_escape(result.run_id)}",
        f"- Created: {result.created_at.isoformat()}",
        f"- Status: {_escape(result.status)}",
        f"- Run mode: {_escape(result.run_mode)}",
        f"- Backend: {_escape(result.backend)}",
        f"- Verification backend: {_escape(result.verification_backend)}",
        "",
    ]
    for index, item in enumerate(result.items, start=1):
        lines.append(f"## {index}. {_escape(item.title)}")
        lines.append("")
        if item.source:
            lines.append(f"- Source: {_escape(item.source)}")
        if _is_web_url(item.url):
            lines.append(f"- Link: [{_escape(item.title)}]({_link_destination(item.url)})")
        elif item.source:
            lines.append(f"- Link: {_escape(item.source)}")
        published = [claim for claim in item.claims if claim.published]
        if not published:
            lines.append("- Status: withheld (no published claims)")
            lines.append("")
            continue
        lines.append("")
        lines.append("Published claims:")
        lines.append("")
        for number, claim in enumerate(published, start=1):
            lines.append(f"{number}. {_escape(claim.text)}")
            lines.extend(_citation_lines(item, result, claim))
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def export_markdown(result: BriefResult) -> str:
    """Render published claims only; unverified runs cannot be exported."""
    if _is_unverified(result):
        raise WorkbenchError("export_unverified")
    return _render_markdown(result)


def markdown_for_result(result: BriefResult) -> str:
    """``BriefResult.export_markdown`` value: empty for unverified runs."""
    if _is_unverified(result):
        return ""
    return _render_markdown(result)


def export_json(result: BriefResult) -> dict:
    """``BriefResult`` dict with only published claims and no trace."""
    if _is_unverified(result):
        raise WorkbenchError("export_unverified")
    data = result.model_dump(mode="json", exclude={"trace"})
    for item in data["items"]:
        item["claims"] = [claim for claim in item["claims"] if claim.get("published")]
        item["contradicted_claims"] = []
    return data
