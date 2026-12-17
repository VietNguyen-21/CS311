"""Offline comparison with the Phase 5 alias-based hybrid retrieval."""

from collections.abc import Callable
from statistics import mean

from veribrief.core.models import Article, Profile
from veribrief.core.text import tokens
from veribrief.rag.retrieval import CorpusIndex, expanded_query

_PHASE_5_ALIASES = (
    ("llm", "large language model"),
    ("ai", "artificial intelligence", "trí tuệ nhân tạo"),
    ("rag", "retrieval augmented generation"),
    ("machine learning", "ml"),
    ("nlp", "natural language processing"),
)


def _phase_5_query(profile: Profile) -> str:
    query_words = set(tokens(profile.interests[0]))
    terms = [profile.interests[0]]
    for aliases in _PHASE_5_ALIASES:
        for alias in aliases:
            if set(tokens(alias)) <= query_words:
                terms.extend(term for term in aliases if term != alias)
    unique = {" ".join(tokens(term)): term for term in terms}
    return " ".join(unique.values())


def _recall_at_10(
    index: CorpusIndex, queries: list[dict], build_query: Callable[[Profile], str]
) -> float:
    def recall(case: dict) -> float:
        profile = Profile(id="benchmark", name="Độc giả", interests=[case["query"]])
        retrieved = {row["article_id"] for row in index.search(build_query(profile), limit=10)}
        relevant = set(case["relevant"])
        return len(retrieved & relevant) / len(relevant)

    return mean(recall(case) for case in queries)


def compare_retrieval(articles: list[Article], queries: list[dict]) -> dict[str, int | float]:
    before = CorpusIndex(articles, tokenize=tokens)
    after = CorpusIndex(articles)
    return {
        "queries": len(queries),
        "articles": len(articles),
        "recall_at_10_before": _recall_at_10(before, queries, _phase_5_query),
        "recall_at_10_after": _recall_at_10(after, queries, expanded_query),
    }
