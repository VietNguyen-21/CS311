"""Canonical catalog for the Wave 2 migration and offline SQLite seed."""

from veribrief.core.models import Source, stable_id
from veribrief.storage.base import Repository

DEFAULT_SOURCES = tuple(
    Source(
        id=stable_id(f"shared-source:{kind}:{locator}", "src_"),
        kind=kind,
        locator=locator,
        name=name,
        retention_hours=720,
        enabled=True,
        shared=True,
    )
    for kind, locator, name in (
        ("rss", "https://huggingface.co/blog/feed.xml", "Hugging Face Blog"),
        ("arxiv", "cs.CL", "arXiv cs.CL"),
        ("github", "langchain-ai/langgraph", "LangGraph Releases"),
        ("rss", "https://blog.cloudflare.com/rss/", "Cloudflare Engineering"),
        ("rss", "https://blog.python.org/feeds/posts/default?alt=rss", "Python Insider"),
        ("arxiv", "cs.AI", "arXiv cs.AI"),
        ("arxiv", "cs.LG", "arXiv cs.LG"),
        ("github", "huggingface/transformers", "Hugging Face Transformers"),
        ("github", "vllm-project/vllm", "vLLM"),
        ("rss", "https://blog.google/innovation-and-ai/technology/ai/rss/", "Google AI Blog"),
        ("rss", "https://openai.com/news/rss.xml", "OpenAI News"),
        ("rss", "https://simonwillison.net/atom/everything/", "Simon Willison"),
    )
)

# The first five catalog entries match the presets enabled in the workbench.
DEFAULT_FOLLOWED_SOURCES = DEFAULT_SOURCES[:5]


def seed_default_sources(repo: Repository) -> int:
    """Fill missing catalog entries on a system-scope repository."""
    existing = {(source.kind, source.locator) for source in repo.list_sources() if source.shared}
    for source in DEFAULT_SOURCES:
        if (source.kind, source.locator) not in existing:
            repo.upsert_source(source)
    return len(DEFAULT_SOURCES)


def postgres_seed_sql() -> str:
    """Generate the INSERT copied into the checked-in Supabase migration."""
    rows = []
    for source in DEFAULT_SOURCES:
        kind, locator, name = ("'" + value.replace("'", "''") + "'" for value in (
            source.kind, source.locator, source.name,
        ))
        rows.append(f"    (null, {kind}, {locator}, {source.retention_hours}, {name}, true)")
    values = ",\n".join(rows)
    return (
        "insert into public.sources (owner_id, kind, locator, retention_hours, name, enabled)\n"
        f"values\n{values}\n"
        "on conflict do nothing;"
    )
