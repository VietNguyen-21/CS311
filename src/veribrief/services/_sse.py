"""Bridge a synchronous producer to a deadline-aware SSE iterator."""

from __future__ import annotations

import json
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from queue import Empty, Queue
from threading import Event, Thread

from .errors import WorkbenchError

SSEEvent = tuple[str, dict]
_JOIN_TIMEOUT_S = 1.0


def elapsed_ms(started: float) -> float:
    return (time.monotonic() - started) * 1000


def error_events(
    error: WorkbenchError, started: float, stage: str | None = None
) -> tuple[SSEEvent, SSEEvent]:
    return ("error", error.envelope(stage)), (
        "done",
        {"status": "failed", "duration_ms": elapsed_ms(started)},
    )


class SSEBridge:
    def __init__(self, deadline: float) -> None:
        self.deadline = deadline
        self.queue: Queue[tuple[SSEEvent, ...]] = Queue()
        self._stop = Event()
        self.advance = Event()

    def cancel(self) -> None:
        self._stop.set()
        self.advance.set()

    def stopped(self) -> bool:
        if time.monotonic() >= self.deadline:
            self.cancel()
        return self._stop.is_set()

    def emit(self, event: str, **payload) -> None:
        if not self.stopped():
            self.queue.put(((event, payload),))
            # Keep at most one progress event ahead of the reader.
            self.advance.wait(max(0, self.deadline - time.monotonic()))
            self.advance.clear()


def stream_sse(
    run_id: str,
    clock: Callable[[], datetime],
    run_timeout_s: float,
    keepalive_s: float,
    work: Callable[[SSEBridge, float], None],
) -> Iterator[str]:
    started = time.monotonic()
    deadline = started + run_timeout_s
    bridge = SSEBridge(deadline)
    worker = Thread(target=work, args=(bridge, started), name=f"veribrief-{run_id}", daemon=True)
    seq = 0

    def frame(kind: str, payload: dict) -> str:
        timestamp = clock().astimezone(UTC).isoformat().replace("+00:00", "Z")
        data = json.dumps(payload | {"run_id": run_id, "seq": seq, "ts": timestamp}, separators=(",", ":"))
        return f"id: {seq}\nevent: {kind}\ndata: {data}\n\n"

    worker.start()
    try:
        while (remaining := deadline - time.monotonic()) > 0:
            try:
                frames = bridge.queue.get(timeout=min(keepalive_s, remaining))
            except Empty:
                if time.monotonic() < deadline:
                    yield ": ping\n\n"
                continue
            if len(frames) == 1 and bridge.stopped():
                break
            for kind, payload in frames:
                yield frame(kind, payload)
                seq += 1
            if len(frames) == 2:
                return
            bridge.advance.set()
    finally:
        bridge.cancel()
        # Interrupted synchronous operations relinquish resources at the next event.
        worker.join(_JOIN_TIMEOUT_S)
    for kind, payload in error_events(WorkbenchError("timeout"), started):
        yield frame(kind, payload)
        seq += 1
