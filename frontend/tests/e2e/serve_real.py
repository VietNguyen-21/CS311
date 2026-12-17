"""Serve the loopback API and delay EOF to exercise browser response cloning."""

import asyncio
import os
import sys
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn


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
