"""VeriBrief: evidence-first personalized technology briefs (RAG core)."""

from veribrief.core.config import Credentials
from veribrief.core.models import Article, Claim, DigestItem, DigestRun, Evidence, Profile, RunOptions, Trace
from veribrief.rag.engine import build_index, run_rag
from veribrief.rag.retrieval import CorpusIndex

__version__ = "0.1.0"

__all__ = [
    "__version__",
    "Article",
    "Claim",
    "CorpusIndex",
    "Credentials",
    "DigestItem",
    "DigestRun",
    "Evidence",
    "Profile",
    "RunOptions",
    "Trace",
    "build_index",
    "run_rag",
]
