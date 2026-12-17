import json
import unicodedata

from veribrief.cli.main import main
from veribrief.core.models import Article, Profile, utcnow
from veribrief.rag.retrieval import matched_keywords
from veribrief.services.dto import DigestItemView


def test_keywords_group_canonical_and_matched_spellings():
    profile = Profile(id="profile", name="Độc giả", interests=["hoc may", "ML", "học máy"])
    article = Article(
        id="article", source="Nguồn", url="https://example.com",
        published_at=utcnow(), title="Machine Learning và HOC MAY",
        content=unicodedata.normalize("NFD", "Học máy giúp dự đoán nhu cầu theo mùa."),
    )

    assert matched_keywords(article, profile) == ["ml", "machine learning", "hoc may", "học máy"]
    assert matched_keywords(article.model_copy(update={
        "title": "The machine was repaired.", "content": "Students were learning about electrical circuits."
    }), profile) == []


def test_cluster_names_are_additive_and_legacy_keywords_are_readable():
    values = {
        "id": "item", "title": "Học máy", "article_ids": ["article"],
        "url": "https://example.com", "source": "Nguồn", "published_at": utcnow(),
        "content_kind": "full_text", "rank_score": 1, "ranking_reason": "",
        "summary": "", "claims": [], "contradicted_claims": [], "match_tier": "in_profile",
        "matched_keywords": ["machine learning", "hoc may", "ml", "solar"],
        "background": [], "what_changed": "", "translation": "", "status": "source_checked",
    }
    item = DigestItemView.model_validate(values).model_dump()

    assert item["matched_keywords"] == values["matched_keywords"]
    assert item["matched_clusters"] == ["ml"]
    assert DigestItemView.model_validate(item).matched_clusters == ["ml"]
    legacy = DigestItemView.model_validate({**values, "matched_keywords": ["hoc may", "solar"]})
    assert legacy.matched_keywords == ["hoc may", "solar"]
    assert legacy.matched_clusters == []


def test_cli_bilingual_retrieval_improves_recall(capsys):
    assert main(["eval", "--retrieval-vi-en"]) == 0
    metrics = json.loads(capsys.readouterr().out)
    assert metrics["queries"] >= 30
    assert 0 <= metrics["recall_at_10_before"] < metrics["recall_at_10_after"] <= 1
