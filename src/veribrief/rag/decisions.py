"""Replaceable decisions; ranking similarity is never presented as entailment."""

from __future__ import annotations

import math
import re
from functools import lru_cache

from pydantic import Field

from veribrief.core.config import Credentials
from veribrief.core.models import Article, Claim, Evidence, Profile, Record, Verdict
from veribrief.core.text import normalize, numeric_tokens, overlap, sentences, suspicious
from veribrief.rag.providers import ProviderError, ProviderSession


class RankedScore(Record):
    article_id: str
    score: float = Field(ge=0, le=1)
    reason: str


class RankedOutput(Record):
    scores: list[RankedScore]


class PairOutput(Record):
    same_event: bool
    reason: str


class EvidencePointer(Record):
    article_id: str
    sentence_id: int = Field(ge=0)


class ClaimDecision(Record):
    claim_id: str
    verdict: Verdict
    confidence: float = Field(ge=0, le=1)
    reason: str
    evidence: list[EvidencePointer]


class VerificationOutput(Record):
    decisions: list[ClaimDecision]


@lru_cache(maxsize=2)
def cross_encoder(name: str):
    try:
        from sentence_transformers import CrossEncoder
    except ImportError as exc:
        raise RuntimeError("Cross-encoder requires: uv sync --extra models --extra dev") from exc
    return CrossEncoder(name, max_length=512, trust_remote_code=False)


def source_evidence(article: Article, index: int) -> Evidence:
    return Evidence(
        article_id=article.id, sentence_id=index, quote=sentences(article.content)[index], url=article.url
    )


def validate_evidence(claim: Claim, articles: dict[str, Article]) -> bool:
    if not claim.evidence:
        return False
    for e in claim.evidence:
        a = articles.get(e.article_id)
        if a is None or e.url != a.url:
            return False
        parts = sentences(a.content)
        if not 0 <= e.sentence_id < len(parts) or parts[e.sentence_id] != e.quote or suspicious(e.quote):
            return False
    return True


def local_verify(claim: Claim, articles: list[Article]) -> Claim:
    parts = [
        (a, i, text) for a in articles for i, text in enumerate(sentences(a.content)) if not suspicious(text)
    ]
    for a, i, text in parts:
        if normalize(claim.text) == normalize(text) and not suspicious(claim.text):
            return claim.model_copy(
                update={
                    "verdict": "supported",
                    "confidence": 1.0,
                    "reason": "Exact source sentence match (extractive baseline; not independent fact checking)",
                    "evidence": [source_evidence(a, i)],
                    "verifier": "local-exact-sentence",
                }
            )
    ranked = sorted(parts, key=lambda r: -overlap(claim.text, r[2]))
    if ranked:
        a, i, text = ranked[0]

        def skeleton(t):
            return re.sub(r"\d+(?:[.,]\d+)*", "NUMBER", t)

        if overlap(claim.text, text) > 0.65 or overlap(skeleton(claim.text), skeleton(text)) > 0.9:
            numbers_claim, numbers_source = numeric_tokens(claim.text), numeric_tokens(text)
            if numbers_claim and numbers_source and numbers_claim != numbers_source:
                return claim.model_copy(
                    update={
                        "verdict": "contradicted",
                        "confidence": 0.75,
                        "reason": "High lexical overlap but conflicting numeric values; heuristic requiring human review",
                        "evidence": [source_evidence(a, i)],
                        "verifier": "local-numeric-heuristic",
                    }
                )

            def neg(t):
                return bool({"not", "never", "no", "without"} & set(t.lower().split()))

            if neg(claim.text) != neg(text):
                return claim.model_copy(
                    update={
                        "verdict": "unclear",
                        "confidence": 0.5,
                        "reason": "Possible negation mismatch; local verifier abstains",
                        "evidence": [source_evidence(a, i)],
                        "verifier": "local-exact-sentence",
                    }
                )
    return claim.model_copy(
        update={
            "verdict": "not_mentioned",
            "confidence": 0.0,
            "reason": "No exact supporting source sentence; local baseline abstains on paraphrases",
            "evidence": [],
            "verifier": "local-exact-sentence",
        }
    )


class DecisionEngine:
    def __init__(
        self,
        backend: str,
        session: ProviderSession,
        credentials: Credentials,
        verification_backend: str | None = None,
    ):
        self.backend = backend
        self.verification_backend = verification_backend or (
            "llm"
            if backend == "cross_encoder" and credentials.has_llm
            else "local"
            if backend == "cross_encoder"
            else backend
        )
        self.session = session
        self.credentials = credentials
        self.records: list[dict] = []

    def rank(
        self, profile: Profile, articles: list[Article], retrieval_scores: dict[str, float]
    ) -> list[dict]:
        if not articles:
            return []
        if self.backend == "local":
            max_score = max(retrieval_scores.values(), default=1) or 1
            out = [
                {
                    "article_id": a.id,
                    "score": retrieval_scores.get(a.id, 0) / max_score,
                    "reason": "BM25 + corpus-fitted LSA dense retrieval; RRF rank fusion",
                }
                for a in articles
            ]
        elif self.backend == "cross_encoder":
            values = cross_encoder(self.credentials.cross_encoder_model).predict(
                [(profile.query, a.title + ". " + a.content[:6000]) for a in articles], batch_size=8
            )
            out = [
                {
                    "article_id": a.id,
                    "score": 1 / (1 + math.exp(-max(-50, min(50, float(score))))),
                    "reason": "BGE cross-encoder similarity (uncalibrated ranking score)",
                }
                for a, score in zip(articles, values, strict=True)
            ]
        elif self.backend == "llm":
            response = self.session.structured(
                "rank",
                "Rate each article's relevance to the reader profile from 0 to 1. "
                "Return exactly one score for every supplied article ID; apply exclusions. Do not rank by date.",
                {
                    "profile": profile.model_dump(),
                    "articles": [{"id": a.id, "title": a.title, "text": a.content[:3500]} for a in articles],
                },
                RankedOutput,
            )
            if {s.article_id for s in response.scores} != {a.id for a in articles} or len(
                response.scores
            ) != len(articles):
                raise ProviderError("Ranking output omitted or duplicated article IDs")
            out = [s.model_dump() for s in response.scores]
        elif self.backend == "jev":
            out = []
            for a in articles:
                answer = self.session.jev(
                    "rank",
                    {"profile": profile.model_dump(), "article": a.title + ". " + a.content[:5000]},
                    {
                        "type": "score",
                        "instructions": "Rate how directly this article addresses the reader's listed interests.",
                        "criteria": [
                            "Unrelated or excluded",
                            "Tangential",
                            "Relevant",
                            "Directly useful and relevant",
                        ],
                    },
                )
                try:
                    score = float(answer["score"]) / 3
                    if not 0 <= score <= 1:
                        raise ValueError
                except (KeyError, ValueError, TypeError):
                    raise ProviderError("Jev relevance score is outside its declared rubric") from None
                out.append(
                    {"article_id": a.id, "score": score, "reason": "Jev ordered relevance rubric (0–3)"}
                )
        else:
            raise ValueError("Unknown decision backend")
        self.records.append({"stage": "ranking", "backend": self.backend, "decisions": out})
        return sorted(out, key=lambda r: (-r["score"], r["article_id"]))

    def same_event(self, first: Article, second: Article) -> bool:
        lead_a, lead_b = sentences(first.content)[0], sentences(second.content)[0]
        if abs((first.published_at - second.published_at).total_seconds()) > 3 * 86400:
            return False
        if self.backend == "local":
            same = (
                overlap(lead_a, lead_b) >= 0.72
                and numeric_tokens(lead_a) == numeric_tokens(lead_b)
                and overlap(first.title, second.title) >= 0.28
            )
            reason = "Lead sentence, title overlap and numeric consistency; uncalibrated baseline"
        elif self.backend == "cross_encoder":
            raw = float(cross_encoder(self.credentials.cross_encoder_model).predict([(lead_a, lead_b)])[0])
            similarity = 1 / (1 + math.exp(-max(-50, min(50, raw))))
            same = (
                similarity >= 0.85
                and overlap(first.title, second.title) >= 0.35
                and numeric_tokens(lead_a) == numeric_tokens(lead_b)
            )
            reason = "Cross-encoder similarity plus conservative guards; threshold 0.85 requires validation"
        elif self.backend == "llm":
            pair = self.session.structured(
                "dedup",
                "Decide whether these two reports describe the SAME concrete event. "
                "Shared topic or product alone is insufficient. A launch and a later review are different events.",
                {
                    "first": {"title": first.title, "text": first.content[:4500]},
                    "second": {"title": second.title, "text": second.content[:4500]},
                },
                PairOutput,
            )
            same, reason = pair.same_event, pair.reason
        elif self.backend == "jev":
            answer = self.session.jev(
                "dedup",
                {
                    "first": first.title + ". " + first.content[:4000],
                    "second": second.title + ". " + second.content[:4000],
                },
                {
                    "type": "noul",
                    "instructions": "Both reports describe the same concrete event, not merely the same topic or product.",
                },
            )
            try:
                probability = float(answer["noul"])
                if not 0 <= probability <= 1:
                    raise ValueError
            except (KeyError, ValueError, TypeError):
                raise ProviderError("Jev returned invalid Noul probability") from None
            same = probability >= 0.8
            reason = f"Jev Noul probability {probability:.4f}; threshold 0.8 requires validation"
        else:
            raise ValueError("Unknown decision backend")
        self.records.append(
            {
                "stage": "dedup",
                "backend": self.backend,
                "first": first.id,
                "second": second.id,
                "same": bool(same),
                "reason": reason,
            }
        )
        return bool(same)

    def verify(self, claims: list[Claim], articles: list[Article]) -> list[Claim]:
        backend = self.verification_backend
        if backend == "local":
            result = [local_verify(c, articles) for c in claims]
        elif backend == "llm":
            response = self.session.structured(
                "verify",
                "Classify every claim using ONLY the supplied source sentences: "
                "supported, contradicted, not_mentioned or unclear. Supported and contradicted require source pointers. "
                "Confidence is an uncalibrated model assessment. Return every claim ID exactly once. "
                "If no source explicitly supports the entire claim, do not label supported.",
                {
                    "claims": [{"id": c.id, "text": c.text} for c in claims],
                    "sources": [
                        {
                            "article_id": a.id,
                            "sentences": [{"id": i, "text": s} for i, s in enumerate(sentences(a.content))][
                                :100
                            ],
                        }
                        for a in articles
                    ],
                },
                VerificationOutput,
            )
            if {r.claim_id for r in response.decisions} != {c.id for c in claims} or len(
                response.decisions
            ) != len(claims):
                raise ProviderError("Verifier output omitted or duplicated claim IDs")
            lookup = {r.claim_id: r for r in response.decisions}
            amap = {a.id: a for a in articles}
            result = []
            for claim in claims:
                r = lookup[claim.id]
                evidence = []
                for ptr in r.evidence:
                    a = amap.get(ptr.article_id)
                    if a is None or ptr.sentence_id >= min(100, len(sentences(a.content))):
                        raise ProviderError("Verifier returned an invalid source pointer")
                    evidence.append(source_evidence(a, ptr.sentence_id))
                new = claim.model_copy(
                    update={
                        "verdict": r.verdict,
                        "confidence": r.confidence,
                        "reason": r.reason,
                        "evidence": evidence,
                        "verifier": "llm",
                    }
                )
                if r.verdict in {"supported", "contradicted"} and not validate_evidence(new, amap):
                    new = new.model_copy(
                        update={
                            "verdict": "unclear",
                            "reason": "Invalid or suspicious evidence; publication blocked",
                        }
                    )
                result.append(new)
        elif backend == "jev":
            result = []
            for claim in claims:
                answer = self.session.jev(
                    "verify",
                    {"claim": claim.text, "sources": [a.content[:10000] for a in articles]},
                    {
                        "type": "choice",
                        "instructions": "Determine the relation between source text and the complete claim.",
                        "criteria": {
                            "supported": "The source explicitly supports the whole claim",
                            "contradicted": "The source explicitly contradicts the claim",
                            "not_mentioned": "The source does not address the claim",
                            "unclear": "The source is ambiguous or insufficient for a reliable decision",
                        },
                    },
                )
                try:
                    label = answer["choice"]
                    confidence = float(answer["confidence"])
                    if (
                        label not in {"supported", "contradicted", "not_mentioned", "unclear"}
                        or not 0 <= confidence <= 1
                    ):
                        raise ValueError
                except (KeyError, ValueError, TypeError):
                    raise ProviderError("Jev returned invalid claim verdict") from None
                # Jev chooses a relation, not evidence pointers. Retrieve a candidate quote separately.
                pool = [
                    (overlap(claim.text, s), a, i)
                    for a in articles
                    for i, s in enumerate(sentences(a.content))
                    if not suspicious(s)
                ]
                best = max(pool, key=lambda r: r[0], default=None)
                evidence = [source_evidence(best[1], best[2])] if best and best[0] > 0 else []
                if confidence < 0.6 or (label in {"supported", "contradicted"} and not evidence):
                    label = "unclear"
                result.append(
                    claim.model_copy(
                        update={
                            "verdict": label,
                            "confidence": confidence,
                            "evidence": evidence,
                            "reason": "Jev relation decision; quote retrieved lexically, not selected by Jev; confidence uncalibrated",
                            "verifier": "jev",
                        }
                    )
                )
        else:
            raise ValueError("Cross-encoder does not support claim entailment; select LLM or local verifier")
        self.records.append(
            {
                "stage": "verification",
                "backend": backend,
                "decisions": [c.model_dump(mode="json") for c in result],
            }
        )
        return result
