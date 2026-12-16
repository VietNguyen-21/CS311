"""Read or record user feedback against a stored run."""

from veribrief.core.models import Feedback
from veribrief.storage.base import Repository

from .errors import InvalidServiceInput


def list_annotations(repo: Repository, run_id: str) -> list[Feedback]:
    if repo.get_run(run_id) is None:
        raise InvalidServiceInput("run not found")
    return repo.list_feedback(run_id)


def add_annotation(
    repo: Repository, run_id: str, claim_id: str | None, label: str | None, note: str | None
) -> str:
    if repo.get_run(run_id) is None:
        raise InvalidServiceInput("run not found")
    if not claim_id or not label:
        raise InvalidServiceInput("--claim and --label are required unless --list is used")
    if note is not None and len(note) > 2000:
        raise InvalidServiceInput("invalid annotation")
    try:
        return repo.add_feedback(run_id, claim_id, label, note)
    except ValueError:
        raise InvalidServiceInput("invalid annotation") from None
