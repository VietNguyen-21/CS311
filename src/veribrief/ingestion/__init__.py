"""Guarded retrieval and normalization of untrusted source material."""

from .fetcher import FetchError, FetchResult, SafeFetcher

__all__ = ["FetchError", "FetchResult", "SafeFetcher"]
