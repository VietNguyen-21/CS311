"""Repository contract and local adapters."""

from veribrief.storage.base import Repository
from veribrief.storage.memory import MemoryRepository
from veribrief.storage.sqlite import SQLiteRepository

__all__ = ["Repository", "MemoryRepository", "SQLiteRepository"]
