"""Validate the ADLC reporting window and return a series of aggregate metrics."""

from datetime import UTC, datetime, timedelta
from typing import Literal, cast

from veribrief.core.models import Record, utcnow

from .auth import AuthenticatedUser
from .errors import WorkbenchError
from .runtime import annotation_store

_GroupBy = Literal["prompt_version", "pipeline_version"]


class FeedbackRatios(Record):
    correct: float
    incorrect: float
    unsure: float


class AdlcMetric(Record):
    version: str
    runs: int
    supported: int
    contradicted: int
    supported_ratio: float
    contradicted_ratio: float
    avg_latency_ms: float | None
    p95_latency_ms: float | None
    feedback_ratios: FeedbackRatios


class AdlcMetrics(Record):
    series: list[AdlcMetric]


def _parse_time(text: str) -> datetime:
    value = datetime.fromisoformat(text)
    return value.astimezone(UTC) if value.tzinfo is not None else value.replace(tzinfo=UTC)


def adlc_metrics(
    group_by: str, from_time: str | None, to_time: str | None, user: AuthenticatedUser | None = None
) -> AdlcMetrics:
    if group_by not in ("prompt_version", "pipeline_version"):
        raise WorkbenchError("invalid_request", message="Hãy nhóm theo phiên bản prompt hoặc pipeline.")

    try:
        end = _parse_time(to_time) if to_time is not None else utcnow()
        start = _parse_time(from_time) if from_time is not None else end - timedelta(days=30)
    except (ValueError, OverflowError):
        raise WorkbenchError("invalid_request", message="Hãy nhập ngày hoặc thời điểm hợp lệ theo ISO 8601.") from None
    if not timedelta(0) < end - start <= timedelta(days=90):
        raise WorkbenchError(
            "invalid_request", message="Thời điểm bắt đầu phải trước thời điểm kết thúc và cách tối đa 90 ngày."
        )

    with annotation_store(user) as repository:
        rows = repository.adlc_metrics(cast(_GroupBy, group_by), start, end, workspace="dev")
    return AdlcMetrics(series=[AdlcMetric.model_validate(row) for row in rows])
