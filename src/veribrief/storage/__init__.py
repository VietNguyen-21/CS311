"""Repository contract and in-memory adapter."""

from veribrief.storage.base import Repository
from veribrief.storage.memory import MemoryRepository

__all__ = ["Repository", "MemoryRepository"]
