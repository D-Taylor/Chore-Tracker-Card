"""Entities for Chore Tracker Lite.

Two kinds:

* ``sensor.chore_tracker_lite_data`` carries the whole dataset in its attributes.
  This is what the card reads, and Home Assistant pushes attribute changes to
  every connected client for free — that is the live sync.
* one sensor per member, whose state is their chores done today, so progress
  can be graphed, used in conditions and shown on ordinary dashboard cards.
"""

from __future__ import annotations

import copy

from homeassistant.components.sensor import SensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.device_registry import DeviceEntryType
from homeassistant.helpers.entity import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.entity_registry import async_get as async_get_entity_registry
from homeassistant.util import dt as dt_util

from . import logic
from .const import DOMAIN, SIGNAL_DATA_UPDATED
from .store import ChoreTrackerLiteStore


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    store: ChoreTrackerLiteStore = hass.data[DOMAIN][entry.entry_id]["store"]

    data_sensor = ChoreTrackerLiteDataSensor(entry, store)
    async_add_entities([data_sensor])

    known: set[str] = set()

    @callback
    def sync_member_entities() -> None:
        """Create entities for new members and drop them for deleted ones."""
        current = {m["id"]: m for m in store.data.get("members") or []}

        added = [
            ChoreTrackerLiteMemberSensor(entry, store, member_id)
            for member_id in current
            if member_id not in known
        ]
        if added:
            known.update(m.member_id for m in added)
            async_add_entities(added)

        removed = known - set(current)
        if removed:
            registry = async_get_entity_registry(hass)
            for member_id in removed:
                unique_id = f"{entry.entry_id}_{member_id}"
                entity_id = registry.async_get_entity_id("sensor", DOMAIN, unique_id)
                if entity_id:
                    registry.async_remove(entity_id)
            known.difference_update(removed)

    sync_member_entities()
    entry.async_on_unload(
        async_dispatcher_connect(hass, SIGNAL_DATA_UPDATED, sync_member_entities)
    )


def _device_info(entry: ConfigEntry) -> DeviceInfo:
    return DeviceInfo(
        identifiers={(DOMAIN, entry.entry_id)},
        name="Chore Tracker Lite",
        manufacturer="Chore Tracker Lite",
        entry_type=DeviceEntryType.SERVICE,
    )


class ChoreTrackerLiteBase(SensorEntity):
    _attr_should_poll = False
    _attr_has_entity_name = True

    def __init__(self, entry: ConfigEntry, store: ChoreTrackerLiteStore) -> None:
        self._entry = entry
        self._store = store
        self._attr_device_info = _device_info(entry)

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(
            async_dispatcher_connect(
                self.hass, SIGNAL_DATA_UPDATED, self.async_write_ha_state
            )
        )


class ChoreTrackerLiteDataSensor(ChoreTrackerLiteBase):
    """The card's data source. Exclude from the recorder — see the README."""

    _attr_name = "Data"
    _attr_icon = "mdi:clipboard-list"

    def __init__(self, entry: ConfigEntry, store: ChoreTrackerLiteStore) -> None:
        super().__init__(entry, store)
        self._attr_unique_id = f"{entry.entry_id}_data"

    @property
    def native_value(self) -> int:
        """A small, meaningful number — never the payload itself."""
        return len(self._store.data.get("chores") or [])

    @property
    def extra_state_attributes(self) -> dict:
        data = self._store.data
        today = dt_util.now().date()
        # A copy, never the store's own lists: the services change those lists
        # in place, and Home Assistant only announces a new state when the
        # new attributes differ from the old ones. Handing it the live lists
        # made the old state change along with them, so a service call never
        # reached the cards.
        return copy.deepcopy(
            {
                "members": data.get("members") or [],
                "chores": data.get("chores") or [],
                "settings": data.get("settings") or {"require_approval": False},
                "today": logic.date_key(today),
                "due_chore_ids": logic.due_chore_ids(data, today),
                "due_by_member": {
                    member["id"]: [
                        chore["id"]
                        for chore in logic.member_chores(data, member["id"], today)
                    ]
                    for member in data.get("members") or []
                },
                "week": logic.week_schedule(data, today),
            }
        )


class ChoreTrackerLiteMemberSensor(ChoreTrackerLiteBase):
    """Chores done today as the state, with progress as attributes."""

    _attr_icon = "mdi:account-child"
    _attr_native_unit_of_measurement = "chores"

    def __init__(self, entry: ConfigEntry, store: ChoreTrackerLiteStore, member_id: str) -> None:
        super().__init__(entry, store)
        self.member_id = member_id
        # Keyed on the internal id, so renaming a member changes the friendly
        # name but keeps the entity id — automations don't break on a typo fix.
        self._attr_unique_id = f"{entry.entry_id}_{member_id}"

    @property
    def _member(self) -> dict | None:
        return logic.find_member(self._store.data, self.member_id)

    @property
    def available(self) -> bool:
        return self._member is not None

    @property
    def name(self) -> str:
        member = self._member
        return member.get("name") if member else self.member_id

    @property
    def _today_chores(self) -> list[dict]:
        return logic.member_chores(self._store.data, self.member_id, dt_util.now().date())

    @property
    def native_value(self) -> int:
        if not self._member:
            return 0
        return sum(1 for chore in self._today_chores if chore["completed"])

    @property
    def extra_state_attributes(self) -> dict:
        if not self._member:
            return {}
        chores = self._today_chores
        done = sum(1 for chore in chores if chore["completed"])
        return {
            "member_id": self.member_id,
            "chores_total": len(chores),
            "chores_done": done,
            "all_done": bool(chores) and done == len(chores),
            "pending_count": sum(1 for chore in chores if chore["pending"]),
        }
