"""BM25 + dense retrieval, rank fusion and sentence-aware chunks.

LSA is a transparent offline dense baseline, not a pretrained semantic encoder.
Sentence Transformers is an explicit optional backend, never a silent fallback.
"""

from __future__ import annotations

import math
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache

import numpy as np

from veribrief.core.models import Article, Profile
from veribrief.core.text import normalize, sentences, suspicious, tokens
from veribrief.rag.synonyms import cluster_matches, folded_tokens, topic_components


@dataclass(frozen=True)
class Chunk:
    id: str
    article_id: str
    sentence_ids: tuple[int, ...]
    text: str


def chunk_article(article: Article, max_words: int = 180, overlap_sentences: int = 1) -> list[Chunk]:
    parts = sentences(article.content)
    chunks: list[Chunk] = []
    start = 0
    while start < len(parts):
        end, count = start, 0
        while end < len(parts) and (count + len(parts[end].split()) <= max_words or end == start):
            count += len(parts[end].split())
            end += 1
        ids = tuple(range(start, end))
        chunks.append(
            Chunk(
                f"{article.id}:c{len(chunks)}",
                article.id,
                ids,
                article.title + ". " + " ".join(parts[i] for i in ids),
            )
        )
        if end >= len(parts):
            break
        start = max(start + 1, end - overlap_sentences)
    return chunks


def rrf(rankings: list[list[str]], k: int = 60) -> dict[str, float]:
    if k < 0:
        raise ValueError("RRF k must be nonnegative")
    result: dict[str, float] = {}
    for ranking in rankings:
        for rank, doc_id in enumerate(dict.fromkeys(ranking), start=1):
            result[doc_id] = result.get(doc_id, 0) + 1 / (k + rank)
    return result


@lru_cache(maxsize=2)
def sentence_model(name: str):
    try:
        from sentence_transformers import SentenceTransformer
    except ImportError as exc:
        raise RuntimeError(
            "Sentence Transformers is not installed. Run: uv sync --extra models --extra dev"
        ) from exc
    return SentenceTransformer(name, trust_remote_code=False)


class DenseEncoder:
    def __init__(
        self, documents: list[str], backend: str = "lsa", model: str = "",
        *, tokenize: Callable[[str], list[str]] = tokens,
        tokenized_documents: list[list[str]] | None = None,
    ):
        self.backend = backend
        self.model = model
        self.tokenize = tokenize
        self.vocab: dict[str, int] = {}
        self.idf = np.zeros(0)
        self.basis = np.zeros((0, 0))
        if backend == "sentence_transformer":
            self.vectors = (
                np.asarray(sentence_model(model).encode(documents, normalize_embeddings=True))
                if documents
                else np.zeros((0, 1))
            )
        elif backend == "lsa":
            docs = tokenized_documents if tokenized_documents is not None else [tokenize(t) for t in documents]
            df = Counter(w for doc in docs for w in set(doc))
            words = sorted(df, key=lambda w: (-df[w], w))[:4000]
            self.vocab = {w: i for i, w in enumerate(words)}
            self.idf = np.array([math.log((1 + len(docs)) / (1 + df[w])) + 1 for w in words])
            x = self._tfidf(docs)
            if x.size:
                rank = min(64, x.shape[0], x.shape[1])
                # Fixed randomized projection; reproducible and bounded for a classroom corpus.
                rng = np.random.default_rng(311)
                omega = rng.normal(size=(x.shape[1], min(rank + 8, x.shape[1])))
                q, _ = np.linalg.qr(x @ omega, mode="reduced")
                _, _, vh = np.linalg.svd(q.T @ x, full_matrices=False)
                self.basis = vh[:rank].T
                self.vectors = self._unit(x @ self.basis)
            else:
                self.vectors = np.zeros((len(documents), 1))
        else:
            raise ValueError("Unknown embedding backend")

    @staticmethod
    def _unit(x: np.ndarray) -> np.ndarray:
        return x / np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-12)

    def _tfidf(self, docs: list[list[str]]) -> np.ndarray:
        matrix = np.zeros((len(docs), len(self.vocab)), dtype=np.float64)
        for i, doc in enumerate(docs):
            for word, count in Counter(doc).items():
                if word in self.vocab:
                    matrix[i, self.vocab[word]] = 1 + math.log(count)
        return self._unit(matrix * self.idf)

    def encode(self, text: str) -> np.ndarray:
        if self.backend == "sentence_transformer":
            return np.asarray(sentence_model(self.model).encode([text], normalize_embeddings=True))[0]
        if not self.vocab:
            return np.zeros(1)
        return self._unit(self._tfidf([self.tokenize(text)]) @ self.basis)[0]


class CorpusIndex:
    def __init__(
        self, articles: list[Article], embedding: str = "lsa", model: str = "",
        *, tokenize: Callable[[str], list[str]] = folded_tokens, lead_only: bool = False,
    ):
        self.articles = {a.id: a for a in articles}
        if len(self.articles) != len(articles):
            raise ValueError("Article IDs must be unique within the corpus")
        if lead_only:
            self.chunks = [Chunk(f"{a.id}:c0", a.id, (), a.title + ". " + a.content[:1200]) for a in articles]
        else:
            self.chunks = [c for a in articles for c in chunk_article(a)]
        self.tokenize = tokenize
        self.docs = [tokenize(c.text) for c in self.chunks]
        self.freqs = [Counter(d) for d in self.docs]
        self.df = Counter(w for d in self.docs for w in set(d))
        self.avg_length = sum(map(len, self.docs)) / max(1, len(self.docs))
        self.dense = DenseEncoder(
            [c.text for c in self.chunks], embedding, model, tokenize=tokenize, tokenized_documents=self.docs,
        )

    def bm25(self, query: str) -> list[float]:
        n = len(self.docs)
        scores = []
        query_words = set(self.tokenize(query))
        for doc, tf in zip(self.docs, self.freqs, strict=True):
            score = 0.0
            for word in query_words:
                if word not in tf:
                    continue
                idf = math.log(1 + (n - self.df[word] + 0.5) / (self.df[word] + 0.5))
                score += (
                    idf
                    * tf[word]
                    * 2.5
                    / (tf[word] + 1.5 * (0.25 + 0.75 * len(doc) / max(1, self.avg_length)))
                )
            scores.append(score)
        return scores

    def search(self, query: str, limit: int = 50, method: str = "hybrid") -> list[dict]:
        if not self.chunks:
            return []
        lexical = self.bm25(query)
        vector = self.dense.vectors @ self.dense.encode(query)
        scores = {}
        if method == "bm25":
            scores = {c.id: lexical[i] for i, c in enumerate(self.chunks) if lexical[i] > 0}
        elif method in {"hybrid", "dense"}:
            dense_rank = [
                self.chunks[i].id
                for i in sorted(range(len(vector)), key=lambda i: (-vector[i], i))
                if vector[i] > 1e-8
            ]
            lexical_rank = [
                self.chunks[i].id
                for i in sorted(range(len(lexical)), key=lambda i: (-lexical[i], i))
                if lexical[i] > 0
            ]
            scores = rrf([dense_rank] if method == "dense" else [lexical_rank, dense_rank])
        else:
            raise ValueError("Unknown retrieval method")
        article_scores: dict[str, dict] = {}
        for i, c in enumerate(self.chunks):
            value = scores.get(c.id, 0)
            if value > 0 and value > article_scores.get(c.article_id, {}).get("score", 0):
                article_scores[c.article_id] = {
                    "article_id": c.article_id,
                    "score": float(value),
                    "bm25": float(lexical[i]),
                    "dense": float(vector[i]),
                    "chunk_id": c.id,
                    "sentence_ids": list(c.sentence_ids),
                    "excerpt": c.text,
                }
        return sorted(article_scores.values(), key=lambda r: (-r["score"], r["article_id"]))[:limit]

    def article_vector(self, article_id: str) -> np.ndarray:
        ids = [i for i, c in enumerate(self.chunks) if c.article_id == article_id]
        if not ids:
            return np.zeros(self.dense.vectors.shape[1])
        mean = self.dense.vectors[ids].mean(axis=0)
        return mean / max(float(np.linalg.norm(mean)), 1e-12)


def expand_interest(interest: str) -> list[str]:
    candidates = [interest.strip()] if interest.strip() else []
    clusters = dict.fromkeys(cluster for cluster, _ in cluster_matches(tokens(interest)))
    for cluster in clusters:
        candidates.extend((cluster.canonical, *cluster.variants))
    return candidates


def expanded_interests(profile: Profile) -> list[str]:
    """All profile interests and variants, deduplicated in profile order."""
    unique: dict[str, str] = {}
    for interest in profile.interests:
        for candidate in expand_interest(interest):
            term = " ".join(folded_tokens(candidate))
            if term:
                unique.setdefault(term, candidate)
    return list(unique.values())


def expanded_query(profile: Profile) -> str:
    """Retrieval query widened with deterministic bilingual clusters."""
    parts = expanded_interests(profile)
    if profile.description:
        parts.append(profile.description)
    return " ".join(parts)


def matched_keywords(article: Article, profile: Profile) -> list[str]:
    """Return canonical labels and matching spellings as plain text."""
    title, content = tokens(article.title), tokens(article.content)
    article_terms = set(folded_tokens(article.title + " " + article.content))
    spellings: dict[str, dict[str, None]] = {}
    for field in (title, content):
        for cluster, spelling in cluster_matches(field, precise=True):
            spellings.setdefault(cluster.canonical, {}).setdefault(spelling, None)

    keywords: dict[str, None] = {}
    for interest in profile.interests:
        words = tokens(interest)
        clusters, modifiers = topic_components(words)
        if not modifiers <= article_terms or any(cluster not in spellings for cluster in clusters):
            continue
        for cluster in clusters:
            keywords.setdefault(cluster, None)
            keywords.update(spellings[cluster])
        if not clusters and modifiers:
            keywords.setdefault(" ".join(words), None)
    return list(keywords)


def _excluded(text: str, topics: list[str]) -> bool:
    folded_text = normalize(text).casefold()
    return any(term in folded_text for topic in topics if (term := normalize(topic).casefold()))


def allowed_for_profile(article: Article, profile: Profile, *, supplied: bool = False) -> bool:
    if _excluded(article.title + " " + article.content, profile.excluded_topics):
        return False
    filters = profile.filters
    if filters.content_kinds and article.content_kind not in filters.content_kinds:
        return False
    if filters.languages and article.language is not None:
        if article.language.lower() not in {language.lower() for language in filters.languages}:
            return False
    # source_ids allow-lists stored-corpus articles by typed source_id. Articles
    # supplied in the request always pass; paste/upload pass as the fallback
    # when the pipeline cannot tell supplied articles apart.
    if filters.source_ids and not supplied and article.origin_type not in ("paste", "upload"):
        if article.source_id not in filters.source_ids:
            return False
    return True


def extractive_sentences(article: Article, query: str, limit: int = 3) -> list[tuple[int, str]]:
    parts = sentences(article.content)
    q = set(tokens(query))
    scored = [
        (i, text, (len(q & set(tokens(text))) / max(1, len(set(tokens(text))))) + (0.15 if i == 0 else 0))
        for i, text in enumerate(parts)
        if not suspicious(text) and len(text) > 25 and "fictional" not in text.lower()
    ]
    chosen = sorted(scored, key=lambda x: (-x[2], x[0]))[:limit]
    return [(i, t) for i, t, _ in sorted(chosen)]
