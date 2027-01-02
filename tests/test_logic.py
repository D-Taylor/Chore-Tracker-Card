"""Behaviour tests for the plain-checklist chore rules.

Free of Home Assistant imports, same as ``logic.py`` itself.

Runs standalone (``python3 tests/test_logic.py``) or under pytest.
"""

import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "custom_components" / "chore_tracker_lite"))

import logic  # noqa: E402

TODAY = date(2026, 8, 22)  # a Saturday -> weekday_index 6
YESTERDAY = logic.date_key(TODAY - timedelta(days=1))
TODAY_KEY = logic.date_key(TODAY)
DOW = logic.weekday_index(TODAY)


def base_data():
    return {
        "members": [{"id": "m1", "name": "Jordan", "avatar": ""}],
        "chores": [],
    }


def chore(**kwargs):
    """A chore whose schedule fields are given to every assigned member."""
    base = {
        "id": "c", "title": "Chore", "recurrence": "daily",
        "assignedTo": ["m1"], "memberStates": {},
    }
    base.update(kwargs)
    keys = ("recurrence", "recurrenceDays", "recurrenceStart", "monthlyWeek", "monthlyDay")
    base.setdefault("schedules", {
        member: {key: base[key] for key in keys if key in base}
        for member in base["assignedTo"]
    })
    return base


# ── weekday maths ────────────────────────────────────────────────────────────

def test_weekday_index_matches_javascript():
    # JS getDay(): Sunday = 0 .. Saturday = 6
    assert logic.weekday_index(date(2026, 8, 23)) == 0  # Sunday
    assert logic.weekday_index(date(2026, 8, 24)) == 1  # Monday
    assert logic.weekday_index(date(2026, 8, 22)) == 6  # Saturday


# ── day scoping ──────────────────────────────────────────────────────────────

def test_weekly_chore_only_shows_on_its_days():
    today_only = chore(id="today", recurrence="weekly", recurrenceDays=[DOW])
    other_day = chore(id="other", recurrence="weekly", recurrenceDays=[(DOW + 3) % 7])
    assert logic.is_chore_due_on(today_only, TODAY) is True
    assert logic.is_chore_due_on(other_day, TODAY) is False


def test_weekdays_chore_hides_at_the_weekend():
    weekday_chore = chore(recurrence="weekdays")
    assert logic.is_chore_due_on(weekday_chore, date(2026, 8, 22)) is False  # Saturday
    assert logic.is_chore_due_on(weekday_chore, date(2026, 8, 23)) is False  # Sunday
    assert logic.is_chore_due_on(weekday_chore, date(2026, 8, 26)) is True   # Wednesday


def test_weekly_with_no_days_picked_falls_back_to_every_day():
    half_configured = chore(recurrence="weekly", recurrenceDays=[])
    assert all(logic.is_chore_due_on(half_configured, d) for d in (TODAY + timedelta(days=n) for n in range(7)))


def test_biweekly_anchor_and_boundaries():
    item = chore(recurrence="biweekly", recurrenceStart="2024-02-29")
    for day, expected in (
        (date(2024, 2, 15), False), (date(2024, 2, 29), True),
        (date(2024, 3, 13), False), (date(2024, 3, 14), True),
        (date(2024, 3, 28), True),
    ):
        assert logic.is_chore_due_on(item, day) is expected
    item["recurrenceStart"] = "invalid"
    assert not logic.is_chore_due_on(item, TODAY)


def test_monthly_clamps_leap_and_short_months():
    item = chore(recurrence="monthly", monthlyWeek=0, monthlyDay=31)
    for day in (date(2024, 2, 29), date(2025, 2, 28), date(2026, 4, 30), date(2026, 5, 31)):
        assert logic.is_chore_due_on(item, day)
    assert not logic.is_chore_due_on(item, date(2024, 2, 28))
    assert logic.is_chore_due_on(chore(recurrence="monthly"), date(2026, 5, 1))


def test_monthly_nth_and_last_weekdays():
    for week, day in ((1, 2), (2, 9), (3, 16), (4, 23), (5, 30)):
        item = chore(recurrence="monthly", monthlyWeek=week, monthlyDay=6)
        assert logic.is_chore_due_on(item, date(2026, 5, day))
        assert not logic.is_chore_due_on(item, date(2026, 5, day - 1))
    assert logic.is_chore_due_on(
        chore(recurrence="monthly", monthlyWeek=5, monthlyDay=0), date(2026, 2, 22)
    )


def test_member_list_filters_to_todays_chores():
    data = base_data()
    data["chores"] = [
        chore(id="daily", title="Make Bed"),
        chore(id="today", title="Take Out Trash", recurrence="weekly", recurrenceDays=[DOW]),
        chore(id="other", title="Mow Lawn", recurrence="weekly", recurrenceDays=[(DOW + 3) % 7]),
    ]
    titles = [c["title"] for c in logic.member_chores(data, "m1", TODAY)]
    assert titles == ["Make Bed", "Take Out Trash"]


def test_all_chores_done_requires_every_chore_completed():
    data = base_data()
    data["chores"] = [
        chore(id="c1", memberStates={"m1": {"completed": True}}),
        chore(id="c2", memberStates={"m1": {"completed": False}}),
    ]
    assert logic.all_chores_done(data, "m1", TODAY) is False
    data["chores"][1]["memberStates"]["m1"]["completed"] = True
    assert logic.all_chores_done(data, "m1", TODAY) is True


def test_all_chores_done_is_false_with_nothing_scheduled():
    data = base_data()
    assert logic.all_chores_done(data, "m1", TODAY) is False


def test_approval_is_required_by_either_setting():
    assert logic.chore_needs_approval({}, False) is False
    assert logic.chore_needs_approval({"requireApproval": False}, True) is True
    assert logic.chore_needs_approval({"requireApproval": True}, False) is True
    assert logic.chore_needs_approval({"requireApproval": True}, True) is True


def test_pending_projection_is_not_complete_or_all_done():
    data = base_data()
    data["chores"] = [
        chore(id="c1", memberStates={"m1": {"completed": True, "pending": True}}),
        chore(id="c2"),
    ]
    first, second = logic.member_chores(data, "m1", TODAY)
    assert first["pending"] is True
    assert first["completed"] is False
    assert second["pending"] is False
    assert second["completed"] is False
    data["chores"].pop()
    assert logic.all_chores_done(data, "m1", TODAY) is False


def test_migrated_undated_pending_request_survives_startup_until_next_occurrence():
    data = base_data()
    data["chores"] = [chore(memberStates={"m1": {"pending": True}})]
    data = logic.sanitize_data(data)
    assert logic.check_recurrence_resets(data, TODAY)
    state = data["chores"][0]["memberStates"]["m1"]
    assert state["pending"] is True
    assert state["lastResetDate"] == TODAY_KEY
    assert not logic.check_recurrence_resets(data, TODAY)
    assert logic.check_recurrence_resets(data, TODAY + timedelta(days=1))
    assert not data["chores"][0]["memberStates"]["m1"].get("pending")


# ── chore ordering ───────────────────────────────────────────────────────────

def test_reorder_chore_moves_to_final_index():
    data = base_data()
    data["chores"] = [chore(id=chore_id) for chore_id in ("a", "b", "c", "d")]

    assert logic.reorder_chore(data, "a", 3) is True
    assert [item["id"] for item in data["chores"]] == ["b", "c", "d", "a"]
    assert logic.reorder_chore(data, "d", 0) is True
    assert [item["id"] for item in data["chores"]] == ["d", "b", "c", "a"]


def test_reorder_chore_ignores_missing_invalid_and_unchanged_moves():
    data = base_data()
    data["chores"] = [chore(id="a"), chore(id="b")]

    assert logic.reorder_chore(data, "missing", 0) is False
    assert logic.reorder_chore(data, "a", -1) is False
    assert logic.reorder_chore(data, "a", 2) is False
    assert logic.reorder_chore(data, "a", 0) is False
    assert [item["id"] for item in data["chores"]] == ["a", "b"]


# ── one-off retirement ───────────────────────────────────────────────────────

def test_one_off_done_today_stays_visible():
    data = base_data()
    data["chores"] = [chore(id="c1", title="Sort Recycling", recurrence="none",
                            memberStates={"m1": {"completed": True, "completedDate": TODAY_KEY}})]
    logic.check_recurrence_resets(data, TODAY)
    assert [c["title"] for c in logic.member_chores(data, "m1", TODAY)] == ["Sort Recycling"]


def test_one_off_done_yesterday_drops_off():
    data = base_data()
    data["chores"] = [chore(id="c1", title="Clean Garage", recurrence="none",
                            memberStates={"m1": {"completed": True, "completedDate": YESTERDAY}})]
    logic.check_recurrence_resets(data, TODAY)
    assert logic.member_chores(data, "m1", TODAY) == []
    assert data["chores"] == []  # everyone finished it, so it is removed outright


def test_legacy_one_off_without_completion_date_is_retired():
    data = base_data()
    data["chores"] = [chore(id="c1", title="Old Chore", recurrence="none",
                            memberStates={"m1": {"completed": True}})]
    logic.check_recurrence_resets(data, TODAY)
    assert logic.member_chores(data, "m1", TODAY) == []


def test_one_off_kept_while_another_member_has_not_finished():
    data = base_data()
    data["members"].append({"id": "m2", "name": "Sarah", "avatar": ""})
    data["chores"] = [chore(id="c1", title="Shared", recurrence="none", assignedTo=["m1", "m2"],
                            memberStates={"m1": {"completed": True, "completedDate": YESTERDAY}})]
    logic.check_recurrence_resets(data, TODAY)
    assert len(data["chores"]) == 1                             # not deleted
    assert logic.member_chores(data, "m1", TODAY) == []            # gone for Jordan
    assert len(logic.member_chores(data, "m2", TODAY)) == 1        # still there for Sarah


# ── recurrence resets ────────────────────────────────────────────────────────

def test_daily_chore_resets():
    data = base_data()
    data["chores"] = [chore(id="c1", memberStates={"m1": {"completed": True,
                                                          "lastResetDate": YESTERDAY}})]
    logic.check_recurrence_resets(data, TODAY)
    assert data["chores"][0]["memberStates"]["m1"]["completed"] is False


def test_reset_is_idempotent_within_a_day():
    data = base_data()
    data["chores"] = [chore(id="c1", memberStates={"m1": {"completed": True,
                                                          "lastResetDate": YESTERDAY}})]
    logic.check_recurrence_resets(data, TODAY)
    data["chores"][0]["memberStates"]["m1"]["completed"] = True  # done again today
    logic.check_recurrence_resets(data, TODAY)
    assert data["chores"][0]["memberStates"]["m1"]["completed"] is True  # not wiped again


def test_reset_preserves_pending_request_from_today():
    data = base_data()
    data["chores"] = [chore(memberStates={
        "m1": {"completed": False, "pending": True, "lastResetDate": TODAY_KEY}
    })]
    logic.check_recurrence_resets(data, TODAY)
    assert data["chores"][0]["memberStates"]["m1"]["pending"] is True


def test_weekly_chore_only_resets_on_its_day():
    data = base_data()
    data["chores"] = [chore(id="c1", recurrence="weekly", recurrenceDays=[(DOW + 1) % 7],
                            memberStates={"m1": {"completed": True,
                                                  "lastResetDate": YESTERDAY}})]
    logic.check_recurrence_resets(data, TODAY)
    assert data["chores"][0]["memberStates"]["m1"]["completed"] is True  # untouched today


def test_catchup_resets_missed_occurrence_and_is_idempotent():
    data = base_data()
    data["chores"] = [chore(recurrence="monthly", monthlyWeek=0, monthlyDay=15,
                            memberStates={"m1": {"completed": True, "pending": True,
                                                 "lastResetDate": "2026-07-15"}})]
    assert logic.check_recurrence_resets(data, TODAY)
    assert data["chores"][0]["memberStates"]["m1"] == {
        "completed": False, "lastResetDate": "2026-08-15"
    }
    assert not logic.check_recurrence_resets(data, TODAY)


def test_catchup_preserves_current_occurrence_completions_and_pending():
    data = base_data()
    data["chores"] = [
        chore(id="completed", recurrence="biweekly", recurrenceStart="2026-08-01",
              memberStates={"m1": {"completed": True, "completedDate": "2026-08-16",
                                   "lastResetDate": "2026-08-01"}}),
        chore(id="pending", recurrence="monthly", monthlyDay=15,
              memberStates={"m1": {"pending": True, "lastResetDate": "2026-08-16"}}),
    ]
    assert not logic.check_recurrence_resets(data, TODAY)
    assert data["chores"][0]["memberStates"]["m1"]["completed"]
    assert data["chores"][1]["memberStates"]["m1"]["pending"]


def test_catchup_biweekly_before_anchor_and_after_missed_occurrence():
    data = base_data()
    item = chore(recurrence="biweekly", recurrenceStart="2026-08-01",
                 memberStates={"m1": {"completed": True, "lastResetDate": "2026-08-01"}})
    data["chores"] = [item]
    assert not logic.check_recurrence_resets(data, date(2026, 7, 31))
    assert logic.check_recurrence_resets(data, date(2026, 8, 17))
    assert item["memberStates"]["m1"] == {"completed": False, "lastResetDate": "2026-08-15"}


# ── one-off changes ──────────────────────────────────────────────────────────
# TODAY is a Saturday; DAY(n) is n days later.

def DAY(offset):
    return TODAY + timedelta(days=offset)


def weekly(**kwargs):
    """A chore normally due on DAY(2)."""
    return chore(recurrence="weekly", recurrenceDays=[(DOW + 2) % 7], **kwargs)


def change(item, source=None, target=None, members=("m1",)):
    ids = (f"e{n}" for n in range(len(item.get("exceptions", [])), 100))
    logic.reschedule_chore(
        item, list(members), None if source is None else DAY(source),
        None if target is None else DAY(target), TODAY, lambda: next(ids),
    )


def due_days(item, member="m1"):
    return [n for n in range(7) if logic.is_chore_due_for(item, member, DAY(n))]


def rejected(*args, **kwargs):
    try:
        change(*args, **kwargs)
    except ValueError:
        return True
    return False


def test_move_skip_and_add_affect_only_that_member():
    item = weekly(assignedTo=["m1", "m2"])
    change(item, source=2, target=3)
    assert (due_days(item), due_days(item, "m2")) == ([3], [2])
    change(item, source=2, members=["m2"])
    assert due_days(item, "m2") == []
    change(item, target=5, members=["guest"])
    assert due_days(item, "guest") == [5]
    assert logic.chore_member_ids(item) == ["m1", "m2", "guest"]


def test_moving_again_rewrites_and_moving_back_clears():
    item = weekly()
    change(item, source=2, target=3)
    change(item, source=3, target=4)
    assert [(e["from"], e["to"]) for e in item["exceptions"]] == [
        (logic.date_key(DAY(2)), logic.date_key(DAY(4)))
    ]
    change(item, source=4, target=2)
    assert item["exceptions"] == []


def test_skipping_removes_added_moved_and_merged_occurrences():
    item = weekly()
    change(item, target=4)
    change(item, source=4)
    assert (due_days(item), item["exceptions"]) == ([2], [])
    item = chore(recurrence="weekly", recurrenceDays=[(DOW + 2) % 7, (DOW + 3) % 7])
    change(item, source=2, target=3)  # merges with the regular DAY(3)
    assert due_days(item) == [3]
    change(item, source=3)
    assert due_days(item) == []
    change(item, target=2)  # adding a skipped day simply restores it
    assert due_days(item) == [2]


def test_invalid_changes_are_rejected():
    item = weekly()
    assert rejected(item, source=1)              # not on that day
    assert rejected(item, target=2)              # already on that day
    assert rejected(item, source=2, target=2)
    assert rejected(item, source=2, target=7)    # outside the window
    assert rejected(item, target=-1)
    assert rejected(chore(recurrence="none"), source=0)
    assert "exceptions" not in item


def test_chore_ticked_today_cannot_be_moved_skipped_or_undone():
    done = {"m1": {"completed": True, "completedDate": TODAY_KEY}}
    item = chore(memberStates=done)
    assert rejected(item, source=0)
    item = weekly(memberStates=done)
    item["exceptions"] = [{"id": "x", "memberId": "m1", "from": None, "to": TODAY_KEY}]
    try:
        logic.undo_reschedule(item, "x", TODAY)
        raise AssertionError("expected a rejection")
    except ValueError:
        pass
    item["memberStates"] = {}
    logic.undo_reschedule(item, "x", TODAY)
    assert item["exceptions"] == []


def test_resets_follow_one_off_changes():
    old = {"completed": True, "lastResetDate": logic.date_key(DAY(-5))}
    for recurrence in (
        {"recurrence": "weekly", "recurrenceDays": [(DOW + 2) % 7]},
        {"recurrence": "biweekly", "recurrenceStart": logic.date_key(DAY(2))},
    ):
        item = chore(**recurrence, memberStates={"m1": dict(old), "guest": dict(old)})
        data = base_data()
        data["chores"] = [item]
        change(item, source=2)
        change(item, target=3, members=["guest"])
        logic.check_recurrence_resets(data, DAY(2))
        assert item["memberStates"]["m1"]["completed"] is True      # skipped: no reset
        logic.check_recurrence_resets(data, DAY(3))
        assert item["memberStates"]["guest"]["completed"] is False  # added: reset


def test_old_changes_are_pruned_and_current_ones_survive_reload():
    data = base_data()
    keep = {"id": "new", "memberId": "m1", "from": YESTERDAY, "to": None}
    data["chores"] = [chore(exceptions=[
        {"id": "old", "memberId": "m1", "from": logic.date_key(DAY(-63)), "to": None},
        keep,
        {"id": "bad", "memberId": "m1", "from": "nonsense", "to": None},
        {"id": "ghost", "memberId": "ghost", "from": None, "to": TODAY_KEY},
    ])]
    data = logic.sanitize_data(data)
    assert [e["id"] for e in data["chores"][0]["exceptions"]] == ["old", "new"]
    assert logic.check_recurrence_resets(data, TODAY)
    assert data["chores"][0]["exceptions"] == [keep]


def test_week_and_today_lists_reflect_changes():
    data = base_data()
    data["members"].append({"id": "m2", "name": "Sarah", "avatar": ""})
    item = chore(recurrence="weekly", recurrenceDays=[DOW])
    data["chores"] = [item]
    change(item, source=0, target=1)
    change(item, target=0, members=["m2"])
    week = logic.week_schedule(data, TODAY)
    assert [i["status"] for i in week[0]["members"]["m1"]] == ["movedAway"]
    assert [i["status"] for i in week[1]["members"]["m1"]] == ["moved"]
    assert [i["status"] for i in week[0]["members"]["m2"]] == ["added"]
    assert logic.member_chores(data, "m1", TODAY) == []
    assert len(logic.member_chores(data, "m2", TODAY)) == 1
    assert logic.due_chore_ids(data, TODAY) == ["c"]


# ── migration / sanitize ─────────────────────────────────────────────────────

def test_sanitize_drops_legacy_fields():
    legacy = {
        "members": [{"id": "m1", "name": "Jordan", "points": 120, "dollars": 12.75,
                     "perfectDays": ["2026-01-01"], "streak": {"start": None, "awarded": 0}}],
        "chores": [{
            "id": "c1", "title": "Dishes", "points": 5, "dollars": 0.5,
            "requireApproval": True, "recurrence": "daily", "assignedTo": ["m1"],
            "memberStates": {"m1": {"completed": True, "completedDate": "2026-01-01",
                                    "pending": True}},
        }],
        "pool": [{"id": "p1", "claimedBy": "m1"}],
        "rewards": [{"id": "r1", "label": "Movie", "cost": 10}],
        "history": [{"id": "h1", "type": "reward"}],
        "settings": {"require_approval": True, "streak_days": 7},
    }
    clean = logic.sanitize_data(legacy)
    assert clean == {
        "members": [{"id": "m1", "name": "Jordan", "avatar": ""}],
        "chores": [{
            "id": "c1", "title": "Dishes", "emoji": "",
            "assignedTo": ["m1"], "requireApproval": True,
            "schedules": {"m1": {"recurrence": "daily", "recurrenceDays": []}},
            "memberStates": {"m1": {"completed": True, "pending": True,
                                    "completedDate": "2026-01-01"}},
        }],
        "settings": {"require_approval": True},
    }


def test_sanitize_drops_states_and_assignments_for_unknown_members():
    legacy = {
        "members": [{"id": "m1", "name": "Jordan"}],
        "chores": [{
            "id": "c1", "title": "Dishes", "recurrence": "none",
            "assignedTo": ["m1", "ghost"],
            "memberStates": {"m1": {"completed": True}, "ghost": {"completed": True}},
        }],
    }
    clean = logic.sanitize_data(legacy)
    assert clean["chores"][0]["assignedTo"] == ["m1"]
    assert list(clean["chores"][0]["memberStates"]) == ["m1"]


def test_sanitize_defaults_approval_and_preserves_false_pending():
    data = base_data()
    data["chores"] = [chore(memberStates={"m1": {"pending": False}})]
    clean = logic.sanitize_data(data)
    assert clean["settings"] == {"require_approval": False}
    assert clean["chores"][0]["requireApproval"] is False
    assert clean["chores"][0]["memberStates"]["m1"]["pending"] is False


def test_sanitize_falls_back_to_none_for_unknown_recurrence():
    legacy = {
        "members": [{"id": "m1"}],
        "chores": [{"id": "c1", "title": "x", "recurrence": "fortnightly", "assignedTo": ["m1"]}],
    }
    clean = logic.sanitize_data(legacy)["chores"][0]
    assert clean["schedules"]["m1"]["recurrence"] == "none"


def test_sanitize_gives_each_assignee_the_old_chore_schedule_once():
    data = base_data()
    data["members"].append({"id": "m2", "name": "Sarah", "avatar": ""})
    old = {
        "id": "c", "recurrence": "biweekly", "recurrenceStart": "2024-02-29",
        "assignedTo": ["m1", "m2"],
    }
    data["chores"] = [old]
    data = logic.sanitize_data(data)
    converted = data["chores"][0]
    assert "recurrence" not in converted
    expected = {"recurrence": "biweekly", "recurrenceDays": [],
                "recurrenceStart": "2024-02-29"}
    assert converted["schedules"] == {"m1": expected, "m2": expected}
    converted["schedules"]["m2"] = {"recurrence": "daily", "recurrenceDays": []}
    assert logic.sanitize_data(data)["chores"] == [converted]  # saved schedules win


# ── per-member schedules ─────────────────────────────────────────────────────

def two_schedules(first, second, **kwargs):
    data = base_data()
    data["members"].append({"id": "m2", "name": "Sarah", "avatar": ""})
    data["chores"] = [chore(
        assignedTo=["m1", "m2"], schedules={"m1": first, "m2": second}, **kwargs
    )]
    return data, data["chores"][0]


def test_members_are_due_and_reset_on_their_own_schedules():
    old = {"completed": True, "lastResetDate": logic.date_key(DAY(-5))}
    data, item = two_schedules(
        {"recurrence": "weekly", "recurrenceDays": [DOW]},
        {"recurrence": "weekly", "recurrenceDays": [(DOW + 2) % 7]},
        memberStates={"m1": dict(old), "m2": dict(old, lastResetDate=YESTERDAY)},
    )
    assert (due_days(item), due_days(item, "m2")) == ([0], [2])
    logic.check_recurrence_resets(data, TODAY)
    assert item["memberStates"]["m1"]["completed"] is False
    assert item["memberStates"]["m2"]["completed"] is True


def test_one_time_and_repeating_members_can_share_a_chore():
    done = {"completed": True, "completedDate": YESTERDAY}
    data, item = two_schedules(
        {"recurrence": "none"}, {"recurrence": "daily"},
        memberStates={"m1": dict(done), "m2": dict(done)},
    )
    assert rejected(item, source=1)
    change(item, source=1, members=["m1", "m2"])  # only applies to Sarah
    assert [e["memberId"] for e in item["exceptions"]] == ["m2"]
    logic.check_recurrence_resets(data, TODAY)
    assert data["chores"] == [item]
    assert logic.member_chores_all(data, "m1") == []
    assert logic.member_chores_all(data, "m2") == [item]


def test_new_assignees_copy_a_schedule_and_individual_changes_win():
    daily = {"recurrence": "daily"}
    assert logic.build_schedules({"m1": daily}, ["m1", "m2"], {}, {}) == {
        "m1": daily, "m2": daily
    }
    assert logic.build_schedules(
        {"m1": daily}, ["m1", "m2"], {"recurrence": "weekdays"},
        {"m2": {"recurrence": "monthly"}},
    ) == {"m1": {"recurrence": "weekdays"}, "m2": {"recurrence": "monthly"}}


def test_sanitize_preserves_legacy_recurrence_fields():
    data = base_data()
    data["chores"] = [
        chore(recurrence="biweekly", recurrenceStart="2024-02-29",
              monthlyWeek=0, monthlyDay=31),
        chore(id="monthly", recurrence="monthly", monthlyWeek=5, monthlyDay=0),
    ]
    first, second = (c["schedules"]["m1"] for c in logic.sanitize_data(data)["chores"])
    assert (first["recurrence"], first["recurrenceStart"], first["monthlyWeek"],
            first["monthlyDay"]) == ("biweekly", "2024-02-29", 0, 31)
    assert (second["recurrence"], second["monthlyWeek"], second["monthlyDay"]) == ("monthly", 5, 0)


def test_sanitize_handles_missing_or_malformed_input():
    empty = {"members": [], "chores": [], "settings": {"require_approval": False}}
    assert logic.sanitize_data(None) == empty
    assert logic.sanitize_data({}) == empty
    assert logic.sanitize_data({"members": "oops", "chores": None}) == {
        "members": [], "chores": [], "settings": {"require_approval": False}
    }


if __name__ == "__main__":
    failures = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"  PASS  {name}")
            except AssertionError as err:
                failures += 1
                print(f"  FAIL  {name}: {err}")
            except Exception as err:  # noqa: BLE001
                failures += 1
                print(f"  ERROR {name}: {type(err).__name__}: {err}")
    print(f"\n{'FAILED' if failures else 'All tests passed'} ({failures} failure(s))")
    sys.exit(1 if failures else 0)
