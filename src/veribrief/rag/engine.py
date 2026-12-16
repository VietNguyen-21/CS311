"""Public in-memory entry points for indexing and running the RAG graph."""

from __future__ import annotations

from typing import Literal

from veribrief.core.config import Credentials
from veribrief.core.models import Article, DigestRun, Profile, RunOptions
from veribrief.rag.pipeline import Pipeline
from veribrief.rag.providers import ProviderSession
from veribrief.rag.retrieval import CorpusIndex


def build_index(
    articles: list[Article],
    *,
    embedding: Literal["lsa", "sentence_transformer"] = "lsa",
    model: str | None = None,
) -> CorpusIndex:
    """Index every supplied article using BM25 and the selected dense encoder."""
    return CorpusIndex(articles, embedding, model or Credentials().embedding_model)


def run_rag(
    articles: list[Article],
    profile: Profile,
    options: RunOptions | None = None,
    *,
    credentials: Credentials | None = None,
    session: ProviderSession | None = None,
) -> DigestRun:
    """Run the RAG graph in memory and return items, claim verdicts, metrics, and traces."""
    opts = options or RunOptions()
    if credentials is None:
        uses_api = opts.mode in {"auto", "live"} or opts.backend in {"llm", "jev"}
        credentials = Credentials.from_env() if uses_api else Credentials()
    return Pipeline(articles, profile, opts, credentials, session=session).execute(include_diagnostics=True)
