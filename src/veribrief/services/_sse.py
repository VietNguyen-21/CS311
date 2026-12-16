"""Bridge a synchronous producer to a deadline-aware SSE iterator."""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable, Generator
from datetime import UTC, datetime
from queue import Empty, Queue
from threading import Event, Thread

from veribrief.core.models import DigestRun

from .errors import WorkbenchError

SSEEvent = tuple[str, dict]
_CLEANUP_GRACE_S = 1.0
_LOGGER = logging.getLogger(__name__)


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
    def __init__(self) -> None:
        self.deadline = float("inf")
        self.queue: Queue[tuple[SSEEvent, ...]] = Queue()
        self.snapshot: DigestRun | None = None
        self.cancel_event = Event()
        self.disconnected = Event()
        self.advance = Event()

    def cancel(self) -> None:
        if self.cancel_event.is_set():
            return
        self.cancel_event.set()
        self.advance.set()
        self.queue.put(())  # Wake a reader waiting for the next frame.

    def stopped(self) -> bool:
        if time.monotonic() >= self.deadline:
            self.cancel()
        return self.cancel_event.is_set()

    def emit(self, event: str, **payload) -> None:
        if not self.stopped():
            self.queue.put(((event, payload),))
            # Keep at most one progress event ahead of the reader.
            self.advance.wait(max(0, self.deadline - time.monotonic()))
            self.advance.clear()


class SSEStream:
    """Allow the transport to signal cancellation while a pull is in flight."""

    def __init__(self, bridge: SSEBridge, frames: Generator[str | None, None, None]) -> None:
        self._bridge = bridge
        self._frames = frames

    def __iter__(self) -> SSEStream:
        return self

    def __next__(self) -> str:
        if self._bridge.disconnected.is_set() or (frame := next(self._frames)) is None:
            raise StopIteration
        return frame

    def cancel(self) -> None:
        self._bridge.disconnected.set()
        self._bridge.cancel()

    def close(self) -> None:
        self._frames.close()


def stream_sse(
    run_id: str,
    clock: Callable[[], datetime],
    run_timeout_s: float,
    keepalive_s: float,
    work: Callable[[SSEBridge, float], None],
    save: Callable[[DigestRun | None, bool, float], None],
) -> SSEStream:
    bridge = SSEBridge()
    return SSEStream(bridge, _frames(bridge, run_id, clock, run_timeout_s, keepalive_s, work, save))


def _frames(
    bridge: SSEBridge,
    run_id: str,
    clock: Callable[[], datetime],
    run_timeout_s: float,
    keepalive_s: float,
    work: Callable[[SSEBridge, float], None],
    save: Callable[[DigestRun | None, bool, float], None],
) -> Generator[str | None, None, None]:
    started = time.monotonic()
    deadline = started + run_timeout_s
    bridge.deadline = deadline
    worker = Thread(target=work, args=(bridge, started), name=f"veribrief-{run_id}", daemon=True)
    seq = 0
    terminal = False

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
            if bridge.disconnected.is_set():
                yield None  # Return control to the transport so it can close and join.
                return
            if bridge.stopped():
                break
            terminal = len(frames) == 2
            if terminal:
                try:
                    save(bridge.snapshot, False, started)
                except Exception:
                    frames = error_events(WorkbenchError("internal_error"), started)
            for kind, payload in frames:
                yield frame(kind, payload)
                seq += 1
            if terminal:
                return
            bridge.advance.set()
    finally:
        bridge.cancel()
        # The reader owns persistence even if an in-flight transport overruns its budget.
        worker.join(max(0.0, deadline + _CLEANUP_GRACE_S - time.monotonic()))
        if not terminal:
            try:
                save(bridge.snapshot, True, started)
            except Exception:
                _LOGGER.warning("Could not save the cancelled run")
    for kind, payload in error_events(WorkbenchError("timeout"), started):
        yield frame(kind, payload)
        seq += 1
