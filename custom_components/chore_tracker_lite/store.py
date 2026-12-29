"""Persistent storage for Chore Tracker Lite.

Holds the family's chore data in Home Assistant's own ``.storage`` rather than
in the Lovelace dashboard config.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

from .const import STORAGE_KEY, STORAGE_VERSION
from .logic import sanitize_data

_LOGGER = logging.getLogger(__name__)


def new_id() -> str:
    """Short opaque id, same shape the card has always generated."""
    return uuid.uuid4().hex[:8]


def empty_data() -> dict[str, Any]:
    return {"members": [], "chores": [], "settings": {"require_approval": False}}


class ChoreTrackerLiteStore:
    """Thin wrapper around ``Store`` holding the plain-checklist data."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._store = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self.data: dict[str, Any] = empty_data()

    async def async_load(self) -> dict[str, Any]:
        stored = await self._store.async_load()
        self.data = sanitize_data(stored) if stored else empty_data()
        return self.data

    def async_schedule_save(self) -> None:
        """Queue a debounced write; several rapid changes collapse into one."""
        self._store.async_delay_save(lambda: self.data, 2)

    async def async_save_now(self) -> None:
        await self._store.async_save(self.data)
