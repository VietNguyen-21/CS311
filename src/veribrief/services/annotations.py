"""Read or record user feedback against a stored run."""

from veribrief.core.models import Feedback, RunWorkspace
from veribrief.storage.base import Repository

from .errors import InvalidServiceInput


def _require_run(repo: Repository, run_id: str, workspace: RunWorkspace | None) -> None:
    run = repo.get_run(run_id)
    if run is None or (workspace is not None and run.workspace != workspace):
        raise InvalidServiceInput("run not found")


def list_annotations(repo: Repository, run_id: str, *, workspace: RunWorkspace | None = None) -> list[Feedback]:
    _require_run(repo, run_id, workspace)
    return repo.list_feedback(run_id)


def add_annotation(
    repo: Repository, run_id: str, claim_id: str | None, label: str | None, note: str | None, *,
    workspace: RunWorkspace | None = None,
) -> str:
    _require_run(repo, run_id, workspace)
    if not claim_id or not label:
        raise InvalidServiceInput("--claim and --label are required unless --list is used")
    if note is not None and len(note) > 2000:
        raise InvalidServiceInput("invalid annotation")
    try:
        return repo.add_feedback(run_id, claim_id, label, note)
    except ValueError:
        raise InvalidServiceInput("invalid annotation") from None
