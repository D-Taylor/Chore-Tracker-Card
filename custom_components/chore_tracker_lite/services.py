"""Service handlers — the only way the plain checklist's data changes.

Each handler mutates the store under a lock, persists, and signals entities
to refresh.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Callable

import voluptuous as vol
from homeassistant.core import Context, HomeAssistant, ServiceCall
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.util import dt as dt_util

from . import logic
from .const import (
    DOMAIN,
    EVENT_ALL_DONE,
    EVENT_CHORE_APPROVED,
    EVENT_CHORE_COMPLETED,
    EVENT_CHORE_PENDING,
    EVENT_CHORE_REJECTED,
    SIGNAL_DATA_UPDATED,
)
from .store import ChoreTrackerLiteStore, new_id

_LOGGER = logging.getLogger(__name__)

MEMBER_ID = vol.Schema({vol.Required("member_id"): cv.string})
CHORE_MEMBER = vol.Schema(
    {vol.Required("chore_id"): cv.string, vol.Required("member_id"): cv.string}
)


def _recurrence_start(value: str) -> str:
    value = cv.string(value)
    parsed = logic.parse_key(value)
    if value and (parsed is None or logic.date_key(parsed) != value):
        raise vol.Invalid("recurrence_start must be an ISO YYYY-MM-DD date")
    return value


SCHEDULE_FIELDS = {
    vol.Optional("recurrence"): vol.In(logic.RECURRENCES),
    vol.Optional("recurrence_days"): [vol.Coerce(int)],
    vol.Optional("recurrence_start"): _recurrence_start,
    vol.Optional("monthly_week"): vol.All(vol.Coerce(int), vol.Range(min=0, max=5)),
    vol.Optional("monthly_day"): vol.All(vol.Coerce(int), vol.Range(min=0, max=31)),
}

CHORE_FIELDS = {
    vol.Optional("title"): cv.string,
    vol.Optional("emoji"): cv.string,
    **SCHEDULE_FIELDS,
    vol.Optional("schedules"): {cv.string: vol.Schema(SCHEDULE_FIELDS)},
    vol.Optional("assigned_to"): [cv.string],
    vol.Optional("require_approval"): cv.boolean,
}


def _schedule_fields(values: dict) -> dict:
    """Service field names to their stored schedule keys."""
    schedule = {
        field: values[key]
        for key, field in (
            ("recurrence", "recurrence"),
            ("recurrence_days", "recurrenceDays"),
            ("recurrence_start", "recurrenceStart"),
            ("monthly_week", "monthlyWeek"),
            ("monthly_day", "monthlyDay"),
        )
        if key in values
    }
    if "recurrenceDays" in schedule:
        schedule["recurrenceDays"] = schedule["recurrenceDays"] or []
    return schedule


def _date(value: str):
    parsed = logic.parse_key(cv.string(value))
    if parsed is None or logic.date_key(parsed) != value:
        raise vol.Invalid("dates must be ISO YYYY-MM-DD")
    return value


def _validate_schedule(chore: dict) -> None:
    recurrence = chore.get("recurrence")
    if recurrence == logic.RECUR_BIWEEKLY:
        start = chore.get("recurrenceStart")
        if not isinstance(start, str) or not logic.parse_key(start) or not start:
            raise ServiceValidationError("A biweekly chore needs a valid start date")
    if recurrence == logic.RECUR_MONTHLY:
        week = chore.get("monthlyWeek", 0)
        day = chore.get("monthlyDay", 1)
        if not isinstance(week, int) or not 0 <= week <= 5:
            raise ServiceValidationError("Monthly week must be between 0 and 5")
        if not isinstance(day, int) or not (1 <= day <= 31 if week == 0 else 0 <= day <= 6):
            raise ServiceValidationError("Invalid day for the selected monthly schedule")


def _schedules(current: dict, assigned: list[str], call_data: dict) -> dict:
    """Validated per-member schedules resulting from a service call."""
    individual = {
        member_id: _schedule_fields(values)
        for member_id, values in (call_data.get("schedules") or {}).items()
    }
    if any(member_id not in assigned for member_id in individual):
        raise ServiceValidationError("A schedule was given for an unassigned member")
    shared = _schedule_fields(call_data)
    schedules = logic.build_schedules(current, assigned, shared, individual)
    for schedule in schedules.values() if schedules else [shared]:
        _validate_schedule(schedule)
    return schedules


def _today(hass: HomeAssistant):
    """Local calendar date — chores roll over at the family's midnight."""
    return dt_util.now().date()


class ChoreTrackerLiteServices:
    """Registers and implements the integration's services."""

    def __init__(self, hass: HomeAssistant, store: ChoreTrackerLiteStore, entry_id: str) -> None:
        self.hass = hass
        self.store = store
        self.entry_id = entry_id
        self._lock = asyncio.Lock()

    @property
    def data(self) -> dict:
        return self.store.data

    def _member(self, member_id: str) -> dict | None:
        return logic.find_member(self.data, member_id)

    def _commit(self) -> None:
        self.store.async_schedule_save()
        async_dispatcher_send(self.hass, SIGNAL_DATA_UPDATED)

    def _fire_chore_event(
        self, event: str, member: dict, chore: dict, context: Context
    ) -> None:
        self.hass.bus.async_fire(
            event, {"member": member.get("name"), "chore": chore.get("title")},
            context=context,
        )

    def _fire_completion(self, member: dict, chore: dict, context: Context) -> None:
        self._fire_chore_event(EVENT_CHORE_COMPLETED, member, chore, context)
        if logic.all_chores_done(self.data, member["id"], _today(self.hass)):
            self.hass.bus.async_fire(
                EVENT_ALL_DONE, {"member": member.get("name")}, context=context
            )

    # ── chores ───────────────────────────────────────────────────────────

    async def toggle_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            chore = logic.find_chore(self.data, call.data["chore_id"])
            member = self._member(call.data["member_id"])
            if not chore or not member:
                return
            states = chore.setdefault("memberStates", {})
            state = states.setdefault(member["id"], {})
            if state.get("pending"):
                state["pending"] = False
                self._commit()
                return
            if logic.chore_needs_approval(
                chore, self.data.get("settings", {}).get("require_approval", False)
            ):
                if state.get("completed"):
                    return
                if logic.repeats_for(chore, member["id"]):
                    state["lastResetDate"] = logic.date_key(_today(self.hass))
                state["pending"] = True
                self._commit()
                self._fire_chore_event(EVENT_CHORE_PENDING, member, chore, call.context)
                return

            state["completed"] = not state.get("completed")
            state["pending"] = False
            if logic.repeats_for(chore, member["id"]):
                state["lastResetDate"] = logic.date_key(_today(self.hass))
            if state["completed"]:
                state["completedDate"] = logic.date_key(_today(self.hass))
            else:
                state.pop("completedDate", None)
            self._commit()
            if state["completed"]:
                self._fire_completion(member, chore, call.context)

    async def approve_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            chore = logic.find_chore(self.data, call.data["chore_id"])
            member = self._member(call.data["member_id"])
            if not chore or not member:
                return
            state = (chore.get("memberStates") or {}).get(member["id"])
            if not state or not state.get("pending"):
                return
            state["pending"] = False
            state["completed"] = True
            state["completedDate"] = logic.date_key(_today(self.hass))
            self._commit()
            self._fire_chore_event(EVENT_CHORE_APPROVED, member, chore, call.context)
            self._fire_completion(member, chore, call.context)

    async def reject_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            chore = logic.find_chore(self.data, call.data["chore_id"])
            member = self._member(call.data["member_id"])
            if not chore or not member:
                return
            state = (chore.get("memberStates") or {}).get(member["id"])
            if not state or not state.get("pending"):
                return
            state["pending"] = False
            self._commit()
            self._fire_chore_event(EVENT_CHORE_REJECTED, member, chore, call.context)

    async def reset_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            chore = logic.find_chore(self.data, call.data["chore_id"])
            if not chore:
                raise ServiceValidationError("Chore not found")
            targets = call.data.get("member_ids")
            if targets is None:
                targets = ([call.data["member_id"]] if call.data.get("member_id")
                           else logic.chore_member_ids(chore))
            assigned = logic.chore_member_ids(chore)
            if "member_ids" in call.data and any(member_id not in assigned for member_id in targets):
                raise ServiceValidationError("A selected member is not assigned to this chore")
            states = chore.setdefault("memberStates", {})
            for member_id in targets:
                if member_id in states:
                    if member_id not in assigned:
                        states.pop(member_id)
                        continue
                    states[member_id] = {"completed": False, "pending": False}
                    if logic.repeats_for(chore, member_id):
                        states[member_id]["lastResetDate"] = logic.date_key(_today(self.hass))
            self._commit()

    async def add_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            assigned = call.data.get("assigned_to") or []
            chore = {
                "id": new_id(),
                "title": call.data["title"],
                "emoji": call.data.get("emoji", ""),
                "assignedTo": assigned,
                "schedules": _schedules({}, assigned, call.data),
                "requireApproval": call.data.get("require_approval", False),
                "memberStates": {},
            }
            self.data.setdefault("chores", []).append(chore)
            self._commit()

    async def update_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            chore = logic.find_chore(self.data, call.data["chore_id"])
            if not chore:
                return
            updated = dict(chore)
            for key, field in (
                ("title", "title"),
                ("emoji", "emoji"),
                ("require_approval", "requireApproval"),
            ):
                if key in call.data:
                    updated[field] = call.data[key]
            before = chore.get("assignedTo") or []
            assigned = before
            if "assigned_to" in call.data:
                assigned = updated["assignedTo"] = call.data["assigned_to"] or []
            updated["schedules"] = _schedules(
                chore.get("schedules") or {}, assigned, call.data
            )

            states = chore.get("memberStates") or {}
            rescheduled = set()
            for member_id in set(before) & set(assigned):
                old = logic.schedule_for(chore, member_id)
                new = logic.schedule_for(updated, member_id)
                if logic.schedule_signature(old) != logic.schedule_signature(new):
                    rescheduled.add(member_id)
                # Old ticks mean something else once a chore starts or stops repeating.
                state = states.get(member_id) or {}
                if (
                    logic.is_recurring(old) != logic.is_recurring(new)
                    and not state.get("pending")
                    and state.get("completedDate") != logic.date_key(_today(self.hass))
                ):
                    states.pop(member_id, None)

            exceptions = chore.get("exceptions") or []
            if exceptions:
                removed = set(before) - set(assigned)
                # Moves and skips refer to the old schedule; extra days still make sense.
                updated["exceptions"] = [
                    item for item in exceptions
                    if item["memberId"] not in removed
                    and logic.can_reschedule(updated, item["memberId"])
                    and not (item["memberId"] in rescheduled and item.get("from"))
                ]
            chore.update(updated)
            if exceptions:
                logic.check_recurrence_resets(self.data, _today(self.hass))
            self._commit()

    async def reschedule_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            chore = logic.find_chore(self.data, call.data["chore_id"])
            if not chore:
                raise ServiceValidationError("Chore not found")
            member_ids = call.data.get("member_ids") or logic.chore_member_ids(chore)
            if any(not self._member(member_id) for member_id in member_ids):
                raise ServiceValidationError("Member not found")
            source, target = (
                logic.parse_key(call.data[key]) if key in call.data else None
                for key in ("from", "to")
            )
            try:
                logic.reschedule_chore(
                    chore, member_ids, source, target, _today(self.hass), new_id
                )
            except ValueError as err:
                raise ServiceValidationError(str(err)) from err
            # A chore added to today must start unticked.
            logic.check_recurrence_resets(self.data, _today(self.hass))
            self._commit()

    async def undo_reschedule(self, call: ServiceCall) -> None:
        async with self._lock:
            chore = logic.find_chore(self.data, call.data["chore_id"])
            if not chore:
                raise ServiceValidationError("Chore not found")
            try:
                logic.undo_reschedule(chore, call.data["exception_id"], _today(self.hass))
            except ValueError as err:
                raise ServiceValidationError(str(err)) from err
            logic.check_recurrence_resets(self.data, _today(self.hass))
            self._commit()

    async def delete_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            chore_id = call.data["chore_id"]
            self.data["chores"] = [
                c for c in self.data.get("chores", []) if c.get("id") != chore_id
            ]
            self._commit()

    async def reorder_chore(self, call: ServiceCall) -> None:
        async with self._lock:
            if "delta" in call.data:
                chores = self.data.get("chores") or []
                index = next(
                    (i for i, chore in enumerate(chores)
                     if chore.get("id") == call.data["chore_id"]), -1
                )
                target = index + call.data["delta"]
                changed = index >= 0 and 0 <= target < len(chores) and target != index
                if changed:
                    chores[index], chores[target] = chores[target], chores[index]
            else:
                changed = logic.reorder_chore(
                    self.data, call.data["chore_id"], call.data["target_index"]
                )
            if changed:
                self._commit()

    # ── members ──────────────────────────────────────────────────────────

    async def add_member(self, call: ServiceCall) -> None:
        async with self._lock:
            self.data.setdefault("members", []).append(
                {
                    "id": new_id(),
                    "name": call.data["name"],
                    "avatar": call.data.get("avatar", ""),
                }
            )
            self._commit()

    async def update_member(self, call: ServiceCall) -> None:
        async with self._lock:
            member = self._member(call.data["member_id"])
            if not member:
                return
            if "name" in call.data:
                member["name"] = call.data["name"]
            if "avatar" in call.data:
                member["avatar"] = call.data["avatar"]
            self._commit()

    async def delete_member(self, call: ServiceCall) -> None:
        async with self._lock:
            member_id = call.data["member_id"]
            self.data["members"] = [
                m for m in self.data.get("members", []) if m.get("id") != member_id
            ]
            for chore in self.data.get("chores", []):
                chore["assignedTo"] = [
                    m for m in (chore.get("assignedTo") or []) if m != member_id
                ]
                (chore.get("memberStates") or {}).pop(member_id, None)
                (chore.get("schedules") or {}).pop(member_id, None)
                if chore.get("exceptions"):
                    chore["exceptions"] = [
                        e for e in chore["exceptions"] if e.get("memberId") != member_id
                    ]
            self._commit()

    # ── system ───────────────────────────────────────────────────────────

    async def set_settings(self, call: ServiceCall) -> None:
        async with self._lock:
            settings = self.data.setdefault("settings", {})
            settings["require_approval"] = call.data["require_approval"]
            self._commit()

    async def run_daily_maintenance(self, call: ServiceCall | None = None) -> None:
        """Reset recurring chores that are due again and retire finished one-offs."""
        async with self._lock:
            changed = logic.check_recurrence_resets(self.data, _today(self.hass))
            if changed:
                _LOGGER.debug("chore_tracker_lite: daily maintenance applied resets")
            self._commit()


SERVICE_SCHEMAS: dict[str, vol.Schema] = {
    "toggle_chore": CHORE_MEMBER,
    "approve_chore": CHORE_MEMBER,
    "reject_chore": CHORE_MEMBER,
    "reset_chore": vol.Schema({
        vol.Required("chore_id"): cv.string,
        vol.Exclusive("member_id", "members"): cv.string,
        vol.Exclusive("member_ids", "members"): [cv.string],
    }),
    "add_chore": vol.Schema({vol.Required("title"): cv.string, **CHORE_FIELDS}),
    "update_chore": vol.Schema({vol.Required("chore_id"): cv.string, **CHORE_FIELDS}),
    "delete_chore": vol.Schema({vol.Required("chore_id"): cv.string}),
    "reschedule_chore": vol.All(
        vol.Schema({
            vol.Required("chore_id"): cv.string,
            vol.Optional("member_ids"): [cv.string],
            vol.Optional("from"): _date,
            vol.Optional("to"): _date,
        }),
        cv.has_at_least_one_key("from", "to"),
    ),
    "undo_reschedule": vol.Schema({
        vol.Required("chore_id"): cv.string,
        vol.Required("exception_id"): cv.string,
    }),
    "reorder_chore": vol.All(
        vol.Schema({
            vol.Required("chore_id"): cv.string,
            vol.Exclusive("target_index", "position"): vol.All(vol.Coerce(int), vol.Range(min=0)),
            vol.Exclusive("delta", "position"): vol.Coerce(int),
        }),
        vol.Any(
            vol.Schema({vol.Required("target_index"): object}, extra=vol.ALLOW_EXTRA),
            vol.Schema({vol.Required("delta"): object}, extra=vol.ALLOW_EXTRA),
        ),
    ),
    "add_member": vol.Schema(
        {vol.Required("name"): cv.string, vol.Optional("avatar"): cv.string}
    ),
    "update_member": vol.Schema(
        {
            vol.Required("member_id"): cv.string,
            vol.Optional("name"): cv.string,
            vol.Optional("avatar"): cv.string,
        }
    ),
    "delete_member": MEMBER_ID,
    "set_settings": vol.Schema({vol.Required("require_approval"): cv.boolean}),
    "run_daily_maintenance": vol.Schema({}),
}


def async_register_services(hass: HomeAssistant, services: ChoreTrackerLiteServices) -> None:
    for name, schema in SERVICE_SCHEMAS.items():
        handler: Callable = getattr(services, name)
        hass.services.async_register(DOMAIN, name, handler, schema=schema)


def async_unregister_services(hass: HomeAssistant) -> None:
    for name in SERVICE_SCHEMAS:
        hass.services.async_remove(DOMAIN, name)
