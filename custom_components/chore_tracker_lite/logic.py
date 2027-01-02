"""Pure chore rules: plain checklist, no HA imports.

Kept free of Home Assistant imports so behaviour can be tested directly.
Callers pass calendar dates rather than these functions reading the clock.
"""

from __future__ import annotations

from calendar import monthrange
from datetime import date, timedelta
from typing import Any, Callable

WINDOW_DAYS = 7     # how far ahead one-off changes can be made, today included
LOOKBACK_DAYS = 62  # how far back resets look for an occurrence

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

def is_chore_due_on(schedule: dict, day: date) -> bool:
    """Whether a schedule falls on a local calendar date."""
    chore = schedule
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


def is_recurring(schedule: dict) -> bool:
    return (schedule.get("recurrence") or RECUR_NONE) != RECUR_NONE


def schedule_for(chore: dict, member_id: str) -> dict:
    """An assigned member's own schedule for a chore."""
    return (chore.get("schedules") or {}).get(member_id) or {}


def repeats_for(chore: dict, member_id: str) -> bool:
    """Whether completion is tracked per date, as opposed to a one-time chore."""
    if member_id in (chore.get("assignedTo") or []):
        return is_recurring(schedule_for(chore, member_id))
    return True  # anyone else only ever has it on specific dates


def can_reschedule(chore: dict, member_id: str) -> bool:
    """One-off changes need a repeating chore, either theirs or someone's."""
    assigned = chore.get("assignedTo") or []
    if member_id in assigned or not assigned:
        return repeats_for(chore, member_id)
    return any(is_recurring(schedule_for(chore, other)) for other in assigned)


def build_schedules(
    current: dict, assigned: list[str], shared: dict, individual: dict
) -> dict:
    """Each assignee's schedule after applying changes for all, then for one.

    A newly assigned member starts from another assignee's schedule.
    """
    template = next(
        (current[m] for m in assigned if m in current),
        next(iter(current.values()), {"recurrence": RECUR_NONE, "recurrenceDays": []}),
    )
    return {
        member_id: {
            **current.get(member_id, template), **shared, **individual.get(member_id, {})
        }
        for member_id in assigned
    }


def member_exceptions(chore: dict, member_id: str) -> list[dict]:
    return [
        item for item in chore.get("exceptions") or []
        if item.get("memberId") == member_id
    ]


def is_chore_due_for(chore: dict, member_id: str, day: date) -> bool:
    """Whether a member has a chore on a date, after one-off changes."""
    assigned = member_id in (chore.get("assignedTo") or [])
    schedule = schedule_for(chore, member_id)
    if assigned and not is_recurring(schedule):
        return True
    key = date_key(day)
    exceptions = member_exceptions(chore, member_id)
    if any(item.get("to") == key for item in exceptions):
        return True
    if any(item.get("from") == key for item in exceptions):
        return False
    return assigned and is_chore_due_on(schedule, day)


def chore_member_ids(chore: dict) -> list[str]:
    """Assigned members, then anyone who has the chore as a one-off."""
    ids = list(chore.get("assignedTo") or [])
    for item in chore.get("exceptions") or []:
        if item.get("to") and item.get("memberId") not in ids:
            ids.append(item["memberId"])
    return ids


def latest_occurrence(chore: dict, member_id: str, today: date) -> date | None:
    """Find a member's most recent scheduled date, including today."""
    # Every valid monthly schedule occurs at least once in any 62-day span.
    for offset in range(min(LOOKBACK_DAYS, today.toordinal())):
        candidate = today - timedelta(days=offset)
        if is_chore_due_for(chore, member_id, candidate):
            return candidate
    return None


# ── one-off changes ──────────────────────────────────────────────────────────

def _is_ticked(chore: dict, member_id: str) -> bool:
    state = member_state(chore, member_id)
    return bool(state.get("completed") or state.get("pending"))


def _keep_ticked_chore(before: dict, after: dict, member_id: str, today: date) -> None:
    if (
        _is_ticked(before, member_id)
        and is_chore_due_for(before, member_id, today)
        and not is_chore_due_for(after, member_id, today)
    ):
        raise ValueError("A chore already done or awaiting approval today cannot be moved or skipped")


def _reschedule_member(
    chore: dict, member_id: str, source: date | None, target: date | None,
    today: date, new_id: Callable[[], str],
) -> list[dict]:
    """Return the chore's exceptions after one member's move, skip or add."""
    if not can_reschedule(chore, member_id):
        raise ValueError("Only recurring chores can be rescheduled")
    exceptions = list(chore.get("exceptions") or [])
    mine = member_exceptions(chore, member_id)

    def record(origin: str | None, destination: str | None) -> None:
        exceptions.append(
            {"id": new_id(), "memberId": member_id, "from": origin, "to": destination}
        )

    if source is None:
        if is_chore_due_for(chore, member_id, target):
            raise ValueError("That chore is already on that day")
        key = date_key(target)
        skips = [e for e in mine if e.get("from") == key and not e.get("to")]
        if skips and member_id in (chore.get("assignedTo") or []):
            return [e for e in exceptions if e not in skips]
        record(None, key)
        return exceptions

    if not is_chore_due_for(chore, member_id, source):
        raise ValueError("That chore is not on that day")
    key = date_key(source)
    incoming = [e for e in mine if e.get("to") == key]
    exceptions = [e for e in exceptions if e not in incoming]
    # The scheduled dates this occurrence stands in for.
    origins = [e["from"] for e in incoming if e.get("from")]
    if (
        member_id in (chore.get("assignedTo") or [])
        and is_chore_due_on(schedule_for(chore, member_id), source)
        and not any(e.get("from") == key for e in mine)
    ):
        origins.append(key)

    if target is None:
        for origin in origins:
            record(origin, None)
        return exceptions
    destination = date_key(target)
    if not origins:
        record(None, destination)
        return exceptions
    for index, origin in enumerate(origins):
        if index:
            record(origin, None)
        elif origin != destination:
            record(origin, destination)
    return exceptions


def reschedule_chore(
    chore: dict, member_ids: list[str], source: date | None, target: date | None,
    today: date, new_id: Callable[[], str],
) -> None:
    """Move (both dates), skip (source only) or add (target only) one occurrence.

    Members the change does not apply to are left alone; ``ValueError`` is
    raised only when it applies to none of them.
    """
    if source is None and target is None:
        raise ValueError("Choose a date to move from or to")
    if source == target:
        raise ValueError("Choose a different day")
    last = today + timedelta(days=WINDOW_DAYS - 1)
    if any(day is not None and not today <= day <= last for day in (source, target)):
        raise ValueError(f"Changes are limited to the next {WINDOW_DAYS} days")

    current = chore
    error: ValueError | None = None
    changed = False
    for member_id in member_ids:
        try:
            updated = dict(current, exceptions=_reschedule_member(
                current, member_id, source, target, today, new_id
            ))
            _keep_ticked_chore(current, updated, member_id, today)
        except ValueError as err:
            error = err
            continue
        current = updated
        changed = True
    if not changed:
        raise error or ValueError("No one to change")
    chore["exceptions"] = current["exceptions"]


def undo_reschedule(chore: dict, exception_id: str, today: date) -> None:
    exceptions = chore.get("exceptions") or []
    item = next((e for e in exceptions if e.get("id") == exception_id), None)
    if item is None:
        raise ValueError("That change no longer exists")
    updated = dict(chore, exceptions=[e for e in exceptions if e is not item])
    _keep_ticked_chore(chore, updated, item.get("memberId"), today)
    chore["exceptions"] = updated["exceptions"]


def schedule_signature(schedule: dict) -> tuple:
    """The parts of a schedule that decide its regular dates."""
    chore = schedule
    recurrence = chore.get("recurrence") or RECUR_NONE
    if recurrence == RECUR_WEEKLY:
        return recurrence, tuple(sorted(chore.get("recurrenceDays") or []))
    if recurrence == RECUR_BIWEEKLY:
        return recurrence, chore.get("recurrenceStart")
    if recurrence == RECUR_MONTHLY:
        return recurrence, chore.get("monthlyWeek") or 0, chore.get("monthlyDay", 1)
    return (recurrence,)


def prune_exceptions(data: dict, today: date) -> bool:
    """Forget changes too old to affect any reset."""
    cutoff = date_key(today - timedelta(days=LOOKBACK_DAYS))
    changed = False
    for chore in data.get("chores") or []:
        exceptions = chore.get("exceptions") or []
        keep = [
            e for e in exceptions
            if max(e.get("from") or "", e.get("to") or "") >= cutoff
        ]
        if len(keep) != len(exceptions):
            chore["exceptions"] = keep
            changed = True
    return changed


def week_schedule(data: dict, today: date) -> list[dict]:
    """Each member's chores for the coming days, including what was changed."""
    week = []
    for offset in range(WINDOW_DAYS):
        day = today + timedelta(days=offset)
        key = date_key(day)
        members = {}
        for member in data.get("members") or []:
            member_id = member["id"]
            items = []
            for chore in member_chores_all(data, member_id):
                recurring = repeats_for(chore, member_id)
                # One-time chores have no date; list them under today only.
                if not recurring and offset:
                    continue
                exceptions = member_exceptions(chore, member_id) if recurring else []
                if is_chore_due_for(chore, member_id, day):
                    change = next((e for e in exceptions if e.get("to") == key), None)
                    if not recurring:
                        status = "once"
                    elif change is None:
                        status = "regular"
                    else:
                        status = "moved" if change.get("from") else "added"
                else:
                    change = next((e for e in exceptions if e.get("from") == key), None)
                    if change is None:
                        continue
                    status = "movedAway" if change.get("to") else "skipped"
                item = {"choreId": chore["id"], "status": status}
                if change:
                    item.update(
                        exceptionId=change["id"],
                        **{"from": change.get("from"), "to": change.get("to")},
                    )
                items.append(item)
            members[member_id] = items
        week.append({"date": key, "members": members})
    return week


def due_chore_ids(data: dict, today: date) -> list[str]:
    """Chores anyone has today."""
    return [
        chore["id"] for chore in data.get("chores") or []
        if any(is_chore_due_for(chore, m, today) for m in chore_member_ids(chore))
    ]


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
    """Every chore a member has, whatever day it falls on."""
    return [
        chore
        for chore in data.get("chores") or []
        if member_id in chore_member_ids(chore)
        and not member_state(chore, member_id).get("archived")
    ]


def member_chores(data: dict, member_id: str, today: date) -> list[dict]:
    """Chores a member should see today, with member-specific flags resolved."""
    result = []
    for chore in member_chores_all(data, member_id):
        if not is_chore_due_for(chore, member_id, today):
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
    undone. A chore every assigned member has finished is removed outright, so
    it stays while anyone still has it on a repeating schedule.
    Entries with no ``completedDate`` predate this feature and are retired now.
    """
    chores = data.get("chores") or []
    keep: list[dict] = []
    changed = False

    for chore in chores:
        assigned = chore.get("assignedTo") or []
        one_time = [m for m in assigned if not is_recurring(schedule_for(chore, m))]
        if not one_time:
            keep.append(chore)
            continue

        states = chore.setdefault("memberStates", {})
        for member_id in one_time:
            state = states.get(member_id)
            if not state or not state.get("completed") or state.get("archived"):
                continue
            if state.get("completedDate") != today:
                state["archived"] = True
                changed = True

        everyone_done = len(one_time) == len(assigned) and all(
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
    changed = prune_exceptions(data, today) or changed

    for chore in data.get("chores") or []:
        states = chore.setdefault("memberStates", {})
        for member_id in chore_member_ids(chore):
            if not repeats_for(chore, member_id):
                continue
            occurrence = latest_occurrence(chore, member_id, today)
            if occurrence is None:
                continue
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


def _clean_schedule(stored: dict) -> dict:
    recurrence = stored.get("recurrence")
    clean = {
        "recurrence": recurrence if recurrence in RECURRENCES else RECUR_NONE,
        "recurrenceDays": [
            day for day in (stored.get("recurrenceDays") or []) if isinstance(day, int)
        ],
    }
    for key in ("recurrenceStart", "monthlyWeek", "monthlyDay"):
        if key in stored:
            clean[key] = stored[key]
    return clean


def _valid_exception(item: Any, member_ids: set) -> bool:
    if not isinstance(item, dict) or not item.get("id") or item.get("memberId") not in member_ids:
        return False
    dates = [item.get("from"), item.get("to")]
    return any(dates) and all(
        value is None or (isinstance(value, str) and parse_key(value) is not None)
        for value in dates
    )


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
        states = {}
        for member_id, state in (chore.get("memberStates") or {}).items():
            if member_id not in member_ids:
                continue
            clean = _clean_member_state(state)
            if clean is not None:
                states[member_id] = clean
        assigned = [
            member_id
            for member_id in (chore.get("assignedTo") or [])
            if member_id in member_ids
        ]
        stored_schedules = chore.get("schedules") or {}
        clean_chore = {
            "id": chore["id"],
            "title": chore.get("title") or "",
            "emoji": chore.get("emoji") or "",
            "requireApproval": bool(chore.get("requireApproval")),
            "assignedTo": assigned,
            # Data saved before per-member schedules has one on the chore itself.
            "schedules": {
                member_id: _clean_schedule(stored_schedules.get(member_id) or chore)
                for member_id in assigned
            },
            "memberStates": states,
        }
        exceptions = [
            {key: item.get(key) for key in ("id", "memberId", "from", "to")}
            for item in chore.get("exceptions") or []
            if _valid_exception(item, member_ids)
            and can_reschedule(clean_chore, item["memberId"])
        ]
        if exceptions:
            clean_chore["exceptions"] = exceptions
        data["chores"].append(clean_chore)

    return data
