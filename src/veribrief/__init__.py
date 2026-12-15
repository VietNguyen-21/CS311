"""VeriBrief: evidence-first personalized technology briefs (RAG core)."""

from .config import Credentials
from .engine import build_index, run_rag
from .models import Article, Claim, DigestItem, DigestRun, Evidence, Profile, RunOptions, Trace
from .retrieval import CorpusIndex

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
