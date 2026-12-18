"""Serve the loopback API and delay EOF to exercise browser response cloning."""

import asyncio
import os
import sys
from contextlib import chdir
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn

from veribrief.core.models import Article, utcnow
from veribrief.services.seed_sources import DEFAULT_SOURCES, seed_default_sources
from veribrief.storage.sqlite import SQLiteRepository


def seed_live_corpus(data_dir: str) -> None:
    now = utcnow()
    with SQLiteRepository(Path(data_dir) / "veribrief.sqlite") as repository:
        seed_default_sources(repository)
        repository.upsert_articles([
            Article(
                id="a_real_rag", url="https://example.invalid/rag-benchmark", title="RAG citation benchmark",
                source=DEFAULT_SOURCES[0].name, source_id=DEFAULT_SOURCES[0].id,
                published_at=now - timedelta(days=1), fetched_at=now, language="en",
                content="The RAG benchmark verifies 50 citations against the original source documents. "
                "The evaluation includes 12 questions about software releases.",
            ),
            Article(
                id="a_real_cloud", url="https://example.invalid/cloud-storage", title="Cloud storage price report",
                source=DEFAULT_SOURCES[3].name, source_id=DEFAULT_SOURCES[3].id,
                published_at=now - timedelta(days=2), fetched_at=now, language="en",
                content="The cloud storage report compared the cost of moving archives between six data centers.",
            ),
        ], retention_hours=720)


def serve(data_dir: str) -> None:
    os.environ.update(
        DATABASE_URL="",
        DEFAULT_LLM_PROVIDER="local",
        GEMINI_API_KEY="",
        GROQ_API_KEY="",
        OPENAI_API_KEY="",
        LLM_API_KEY="",
        TYPESAFE_API_KEY="",
        JEV_API_KEY="",
        SUPABASE_URL="",
        VERIBRIEF_DATA_DIR=data_dir,
        VERIBRIEF_DEV_MODE="true",
        PYTHON_DOTENV_DISABLED="1",
    )
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    from api.index import app

    seed_live_corpus(data_dir)

    async def delay_stream_eof(scope, receive, send):
        async def relay(message):
            if (
                scope.get("path") == "/api/briefs/stream"
                and message["type"] == "http.response.body"
                and not message.get("more_body", False)
            ):
                await asyncio.sleep(0.25)
            await send(message)

        await app(scope, receive, relay)

    uvicorn.run(delay_stream_eof, host="127.0.0.1", port=8000)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="veribrief-playwright-") as data_dir, chdir(data_dir):
        serve(data_dir)
