"""The boundary between the agents and whichever simulator is authoritative.

Agents never call an adapter. From Phase B the executor, after the policy gate approves an action, is the
only caller of `apply`.
"""
from __future__ import annotations

from typing import Any, Protocol


class SimulationAdapter(Protocol):
    name: str
    authoritative_for: tuple[str, ...]

    def describe(self) -> dict[str, Any]: ...

    async def apply(self, action: dict[str, Any]) -> dict[str, Any]:
        """Apply one approved action and return the simulator's reported result."""
        ...
