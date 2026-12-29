"""Pure chore rules: plain checklist, no HA imports.

Kept free of Home Assistant imports so behaviour can be tested directly.
Callers pass calendar dates rather than these functions reading the clock.
"""

from __future__ import annotations

from calendar import monthrange
from datetime import date, timedelta
from typing import Any

RECUR_NONE = "none"
RECUR_DAILY = "daily"
RECUR_WEEKDAYS = "weekdays"
RECUR_WEEKLY = "weekly"
RECUR_BIWEEKLY = "biweekly"
RECUR_MONTHLY = "monthly"
RECURRENCES = (
    RECUR_NONE, RECUR_DAILY, RECUR_WEEKDAYS, RECUR_WEEKLY,
    RECUR_BIWEEKLY, RECUR_MONTHLY,
)


# ── dates ────────────────────────────────────────────────────────────────────

def date_key(day: date) -> str:
    return day.strftime("%Y-%m-%d")


def parse_key(key: str) -> date | None:
    try:
        year, month, day = (int(part) for part in key.split("-"))
        return date(year, month, day)
    except (ValueError, AttributeError):
        return None


def weekday_index(day: date) -> int:
    """0=Sunday .. 6=Saturday, matching JavaScript's ``Date.getDay()``."""
    return (day.weekday() + 1) % 7


# ── scheduling ───────────────────────────────────────────────────────────────

def is_chore_due_on(chore: dict, day: date) -> bool:
    """Whether a chore is scheduled for a local calendar date."""
    recurrence = chore.get("recurrence") or RECUR_NONE
    dow = weekday_index(day)
    if recurrence == RECUR_WEEKDAYS:
        return 1 <= dow <= 5
    if recurrence == RECUR_WEEKLY:
        days = chore.get("recurrenceDays") or []
        return not days or dow in days
    if recurrence == RECUR_BIWEEKLY:
        start = parse_key(chore.get("recurrenceStart") or "")
        return start is not None and (day - start).days >= 0 and (day - start).days % 14 == 0
    if recurrence == RECUR_MONTHLY:
        week = chore.get("monthlyWeek") or 0
        monthly_day = chore.get("monthlyDay")
        if monthly_day is None:
            monthly_day = 1
        if not isinstance(week, int) or not isinstance(monthly_day, int):
            return False
        last = monthrange(day.year, day.month)[1]
        if week == 0:
            return 1 <= monthly_day <= 31 and day.day == min(monthly_day, last)
        if not 1 <= week <= 5 or not 0 <= monthly_day <= 6 or dow != monthly_day:
            return False
        return day.day + 7 > last if week == 5 else (day.day - 1) // 7 + 1 == week
    return True


def latest_occurrence(chore: dict, today: date) -> date | None:
    """Find the most recent scheduled date, including today."""
    if chore.get("recurrence") == RECUR_BIWEEKLY:
        start = parse_key(chore.get("recurrenceStart") or "")
        if start is None or start > today:
            return None
        return start + timedelta(days=((today - start).days // 14) * 14)
    # Every valid monthly schedule occurs at least once in any 62-day span.
    for offset in range(min(62, today.toordinal())):
        candidate = today - timedelta(days=offset)
        if is_chore_due_on(chore, candidate):
            return candidate
    return None


def member_state(chore: dict, member_id: str) -> dict:
    return (chore.get("memberStates") or {}).get(member_id) or {}


def chore_needs_approval(chore: dict, require_all: bool) -> bool:
    return bool(require_all or chore.get("requireApproval"))


def find_member(data: dict, member_id: str) -> dict | None:
    for member in data.get("members") or []:
        if member.get("id") == member_id:
            return member
    return None


def find_chore(data: dict, chore_id: str) -> dict | None:
    for chore in data.get("chores") or []:
        if chore.get("id") == chore_id:
            return chore
    return None


def reorder_chore(data: dict, chore_id: str, target_index: int) -> bool:
    """Move a chore to its final index in the shared chore list."""
    chores = data.get("chores") or []
    current_index = next(
        (index for index, chore in enumerate(chores) if chore.get("id") == chore_id),
        -1,
    )
    if current_index < 0 or target_index < 0 or target_index >= len(chores):
        return False
    if current_index == target_index:
        return False
    chores.insert(target_index, chores.pop(current_index))
    return True


def member_chores_all(data: dict, member_id: str) -> list[dict]:
    """Every chore assigned to a member, whatever day it falls on."""
    return [
        chore
        for chore in data.get("chores") or []
        if member_id in (chore.get("assignedTo") or [])
        and not member_state(chore, member_id).get("archived")
    ]


def member_chores(data: dict, member_id: str, today: date) -> list[dict]:
    """Chores a member should see today, with member-specific flags resolved."""
    result = []
    for chore in member_chores_all(data, member_id):
        if not is_chore_due_on(chore, today):
            continue
        entry = dict(chore)
        state = member_state(chore, member_id)
        entry["pending"] = bool(state.get("pending"))
        entry["completed"] = bool(state.get("completed")) and not entry["pending"]
        result.append(entry)
    return result


def all_chores_done(data: dict, member_id: str, today: date) -> bool:
    chores = member_chores(data, member_id, today)
    return bool(chores) and all(chore["completed"] for chore in chores)


# ── daily maintenance ────────────────────────────────────────────────────────

def retire_finished_one_offs(data: dict, today: str) -> bool:
    """Drop one-time chores once the day they were finished has passed.

    They stay visible, ticked, for the rest of that day so a mis-tap can be
    undone. A chore every assigned member has finished is removed outright.
    Entries with no ``completedDate`` predate this feature and are retired now.
    """
    chores = data.get("chores") or []
    keep: list[dict] = []
    changed = False

    for chore in chores:
        recurrence = chore.get("recurrence") or RECUR_NONE
        if recurrence != RECUR_NONE:
            keep.append(chore)
            continue

        states = chore.setdefault("memberStates", {})
        assigned = chore.get("assignedTo") or []
        for member_id in assigned:
            state = states.get(member_id)
            if not state or not state.get("completed") or state.get("archived"):
                continue
            if state.get("completedDate") != today:
                state["archived"] = True
                changed = True

        everyone_done = bool(assigned) and all(
            (states.get(member_id) or {}).get("archived") for member_id in assigned
        )
        if everyone_done:
            changed = True
        else:
            keep.append(chore)

    if len(keep) != len(chores):
        data["chores"] = keep
    return changed


def check_recurrence_resets(data: dict, today: date) -> bool:
    """Reset recurring chores that are due again, and retire finished one-offs."""
    changed = retire_finished_one_offs(data, date_key(today))

    for chore in data.get("chores") or []:
        recurrence = chore.get("recurrence") or RECUR_NONE
        if recurrence == RECUR_NONE:
            continue
        occurrence = latest_occurrence(chore, today)
        if occurrence is None:
            continue

        states = chore.setdefault("memberStates", {})
        for member_id in chore.get("assignedTo") or []:
            state = states.setdefault(member_id, {})
            reset = parse_key(state.get("lastResetDate") or "")
            completed = parse_key(state.get("completedDate") or "")
            if state.get("pending") and reset is None and completed is None:
                state["lastResetDate"] = date_key(occurrence)
                changed = True
                continue
            if any(d is not None and occurrence <= d <= today for d in (reset, completed)):
                continue
            states[member_id] = {"completed": False, "lastResetDate": date_key(occurrence)}
            changed = True

    return changed


# ── storage validation ───────────────────────────────────────────────────────

def _clean_member_state(state: Any) -> dict | None:
    if not isinstance(state, dict):
        return None
    clean = {"completed": bool(state.get("completed"))}
    if "pending" in state:
        clean["pending"] = bool(state["pending"])
    for key in ("completedDate", "lastResetDate"):
        if state.get(key):
            clean[key] = state[key]
    if state.get("archived"):
        clean["archived"] = True
    return clean


def sanitize_data(stored: Any) -> dict:
    """Keep checklist and approval fields, dropping legacy reward fields."""
    data: dict[str, Any] = {
        "members": [], "chores": [], "settings": {"require_approval": False}
    }
    if not isinstance(stored, dict):
        return data

    settings = stored.get("settings")
    if isinstance(settings, dict):
        data["settings"]["require_approval"] = bool(settings.get("require_approval"))

    for member in stored.get("members") or []:
        if not isinstance(member, dict) or not member.get("id"):
            continue
        data["members"].append(
            {
                "id": member["id"],
                "name": member.get("name") or "",
                "avatar": member.get("avatar") or "",
            }
        )
    member_ids = {member["id"] for member in data["members"]}

    for chore in stored.get("chores") or []:
        if not isinstance(chore, dict) or not chore.get("id"):
            continue
        recurrence = chore.get("recurrence")
        states = {}
        for member_id, state in (chore.get("memberStates") or {}).items():
            if member_id not in member_ids:
                continue
            clean = _clean_member_state(state)
            if clean is not None:
                states[member_id] = clean
        clean_chore = {
            "id": chore["id"],
            "title": chore.get("title") or "",
            "emoji": chore.get("emoji") or "",
            "recurrence": recurrence if recurrence in RECURRENCES else RECUR_NONE,
            "requireApproval": bool(chore.get("requireApproval")),
            "recurrenceDays": [
                day for day in (chore.get("recurrenceDays") or []) if isinstance(day, int)
            ],
            "assignedTo": [
                member_id
                for member_id in (chore.get("assignedTo") or [])
                if member_id in member_ids
            ],
            "memberStates": states,
        }
        for key in ("recurrenceStart", "monthlyWeek", "monthlyDay"):
            if key in chore:
                clean_chore[key] = chore[key]
        data["chores"].append(clean_chore)

    return data
