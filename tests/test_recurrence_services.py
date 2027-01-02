"""Tests for recurrence service payloads and sensor attributes."""

import importlib.util
import unittest
from datetime import date, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

HA_AVAILABLE = importlib.util.find_spec("homeassistant") is not None
if HA_AVAILABLE:
    import voluptuous as vol
    from custom_components.chore_tracker_lite.const import DOMAIN, STORAGE_KEY, EVENT_CHORE_PENDING
    from custom_components.chore_tracker_lite.frontend import RESOURCE_URL, _register_resource
    from custom_components.chore_tracker_lite.sensor import ChoreTrackerLiteDataSensor, ChoreTrackerLiteMemberSensor
    from custom_components.chore_tracker_lite.services import (
        ChoreTrackerLiteServices,
        SERVICE_SCHEMAS,
    )
    from homeassistant.exceptions import ServiceValidationError


@unittest.skipUnless(HA_AVAILABLE, "Home Assistant is not installed")
class RecurrenceServicesTests(unittest.IsolatedAsyncioTestCase):
    async def test_lite_identifiers_and_resource_do_not_replace_original(self):
        self.assertEqual(DOMAIN, "chore_tracker_lite")
        self.assertEqual(STORAGE_KEY, "chore_tracker_lite")
        self.assertEqual(EVENT_CHORE_PENDING, "chore_tracker_lite_chore_pending")
        self.assertEqual(RESOURCE_URL, "/local/chore-tracker-lite-card.js")
        resources = SimpleNamespace(
            loaded=True,
            async_items=Mock(return_value=[{"id": "old", "url": "/local/chore-tracker-card.js?v=old"}]),
            async_create_item=AsyncMock(),
            async_update_item=AsyncMock(),
        )
        hass = SimpleNamespace(data={"lovelace": SimpleNamespace(resources=resources)})
        await _register_resource(hass, f"{RESOURCE_URL}?v=new")
        resources.async_create_item.assert_awaited_once_with({
            "res_type": "module", "url": f"{RESOURCE_URL}?v=new",
        })
        resources.async_update_item.assert_not_awaited()

    async def test_add_and_update_preserve_schedule_fields(self):
        store = SimpleNamespace(
            data={"members": [], "chores": [], "settings": {}},
            async_schedule_save=Mock(),
        )
        service = ChoreTrackerLiteServices(SimpleNamespace(), store, "entry")
        payload = SERVICE_SCHEMAS["add_chore"]({
            "title": "Vacuum",
            "recurrence": "biweekly",
            "recurrence_start": "2026-01-03",
            "assigned_to": ["m"],
        })
        with patch("custom_components.chore_tracker_lite.services.async_dispatcher_send"):
            await service.add_chore(SimpleNamespace(data=payload))
            chore = store.data["chores"][0]
            self.assertEqual(chore["schedules"], {"m": {
                "recurrence": "biweekly", "recurrenceDays": [],
                "recurrenceStart": "2026-01-03",
            }})
            payload = SERVICE_SCHEMAS["update_chore"]({
                "chore_id": chore["id"],
                "recurrence": "monthly",
                "monthly_week": 5,
                "monthly_day": 6,
            })
            await service.update_chore(SimpleNamespace(data=payload))
        schedule = chore["schedules"]["m"]
        self.assertEqual(schedule["recurrence"], "monthly")
        self.assertEqual(schedule["monthlyWeek"], 5)
        self.assertEqual(schedule["monthlyDay"], 6)
        self.assertEqual(store.async_schedule_save.call_count, 2)

    async def test_members_keep_their_own_schedules(self):
        store = SimpleNamespace(
            data={"members": [{"id": m} for m in "abc"], "chores": [], "settings": {}},
            async_schedule_save=Mock(),
        )
        service = ChoreTrackerLiteServices(SimpleNamespace(), store, "entry")

        def call(name, **data):
            return getattr(service, name)(
                SimpleNamespace(data=SERVICE_SCHEMAS[name](data)))

        with patch("custom_components.chore_tracker_lite.services.async_dispatcher_send"), \
                patch("custom_components.chore_tracker_lite.services._today",
                      return_value=date(2027, 1, 5)):
            await call("add_chore", title="Dishes", assigned_to=["a", "b"], schedules={
                "a": {"recurrence": "weekly", "recurrence_days": [4]},
                "b": {"recurrence": "weekly", "recurrence_days": [5]},
            })
            chore = store.data["chores"][0]
            key = {"chore_id": chore["id"]}
            await call("reschedule_chore", **key, member_ids=["a"],
                       **{"from": "2027-01-07", "to": "2027-01-06"})
            await call("reschedule_chore", **key, member_ids=["b"],
                       **{"from": "2027-01-08", "to": "2027-01-09"})
            await call("update_chore", **key, schedules={"a": {"recurrence_days": [1]}})
            self.assertEqual([e["memberId"] for e in chore["exceptions"]], ["b"])
            self.assertEqual(
                [chore["schedules"][m]["recurrenceDays"] for m in "ab"], [[1], [5]])

            chore["memberStates"]["b"] = {"completed": True, "completedDate": "2027-01-01"}
            await call("update_chore", **key, assigned_to=["b", "c"],
                       schedules={"b": {"recurrence": "none"}})
            self.assertEqual(list(chore["schedules"]), ["b", "c"])
            self.assertEqual(chore["schedules"]["c"]["recurrenceDays"], [5])
            self.assertNotIn("b", chore["memberStates"])  # old weekly tick discarded
            with self.assertRaises(ServiceValidationError):
                await call("update_chore", **key, schedules={"x": {"recurrence": "daily"}})
            with self.assertRaises(ServiceValidationError):
                await call("update_chore", **key, schedules={"c": {"recurrence": "biweekly"}})
            await service.delete_member(SimpleNamespace(data={"member_id": "c"}))
            self.assertEqual(list(chore["schedules"]), ["b"])

    async def test_invalid_schedule_does_not_change_existing_chore(self):
        chore = {"id": "c", "title": "Original", "recurrence": "daily"}
        store = SimpleNamespace(
            data={"members": [], "chores": [chore]},
            async_schedule_save=Mock(),
        )
        service = ChoreTrackerLiteServices(SimpleNamespace(), store, "entry")
        for update in (
            {"recurrence": "biweekly"},
            {"recurrence": "monthly", "monthly_week": 5, "monthly_day": 31},
            {"recurrence": "monthly", "monthly_week": 0, "monthly_day": 0},
        ):
            payload = SERVICE_SCHEMAS["update_chore"]({"chore_id": "c", **update})
            with self.assertRaises(ServiceValidationError):
                await service.update_chore(SimpleNamespace(data=payload))
            self.assertEqual(chore, {"id": "c", "title": "Original", "recurrence": "daily"})
        store.async_schedule_save.assert_not_called()

    def test_sensor_publishes_server_calculated_due_chores(self):
        store = SimpleNamespace(data={
            "members": [],
            "settings": {},
            "chores": [
                {"id": "due", "assignedTo": ["a"], "schedules": {
                    "a": {"recurrence": "biweekly", "recurrenceStart": "2026-01-03"}}},
                {"id": "not-due", "assignedTo": ["a"], "schedules": {
                    "a": {"recurrence": "monthly", "monthlyWeek": 0, "monthlyDay": 31}}},
            ],
        })
        sensor = ChoreTrackerLiteDataSensor(SimpleNamespace(entry_id="entry"), store)
        with patch(
            "custom_components.chore_tracker_lite.sensor.dt_util.now",
            return_value=datetime.combine(date(2026, 1, 17), datetime.min.time()),
        ):
            attributes = sensor.extra_state_attributes
        self.assertEqual(attributes["today"], "2026-01-17")
        self.assertEqual(attributes["due_chore_ids"], ["due"])

    async def test_reschedule_undo_and_cleanup(self):
        chore = {"id": "c", "title": "Trash", "assignedTo": ["a"],
                 "schedules": {"a": {"recurrence": "weekly", "recurrenceDays": [4]}},
                 "memberStates": {"b": {"completed": True, "lastResetDate": "2026-12-25"}}}
        store = SimpleNamespace(
            data={"members": [{"id": "a"}, {"id": "b"}], "chores": [chore], "settings": {}},
            async_schedule_save=Mock(),
        )
        service = ChoreTrackerLiteServices(SimpleNamespace(), store, "entry")

        def call(name, **data):
            return getattr(service, name)(
                SimpleNamespace(data=SERVICE_SCHEMAS[name]({"chore_id": "c", **data})))

        def changes():
            return [(e["memberId"], e["from"], e["to"]) for e in chore.get("exceptions", [])]

        today = date(2027, 1, 5)  # Tuesday
        with patch("custom_components.chore_tracker_lite.services.async_dispatcher_send"), \
                patch("custom_components.chore_tracker_lite.services._today", return_value=today):
            await call("reschedule_chore", **{"from": "2027-01-07", "to": "2027-01-08"})
            await call("reschedule_chore", member_ids=["b"], to="2027-01-05")
            self.assertEqual(changes(), [
                ("a", "2027-01-07", "2027-01-08"), ("b", None, "2027-01-05"),
            ])
            self.assertFalse(chore["memberStates"]["b"]["completed"])
            await call("reset_chore", member_ids=["b"])
            with self.assertRaises(ServiceValidationError):
                await call("reschedule_chore", **{"from": "2027-01-06"})

            # Saving an unchanged schedule keeps changes; a new one drops moves only.
            await call("update_chore", recurrence="weekly", recurrence_days=[4])
            self.assertEqual(len(changes()), 2)
            await call("update_chore", recurrence="weekly", recurrence_days=[3])
            self.assertEqual(changes(), [("b", None, "2027-01-05")])
            await call("undo_reschedule", exception_id=chore["exceptions"][0]["id"])
            self.assertEqual(changes(), [])

            await call("reschedule_chore", to="2027-01-09")
            await call("update_chore", assigned_to=[])
            self.assertEqual(changes(), [])
            await call("reschedule_chore", member_ids=["b"], to="2027-01-09")
            await service.delete_member(SimpleNamespace(data={"member_id": "b"}))
            self.assertEqual(changes(), [])
        for data in ({}, {"from": "tomorrow"}):
            with self.assertRaises(vol.Invalid):
                SERVICE_SCHEMAS["reschedule_chore"]({"chore_id": "c", **data})

    async def test_reset_selected_single_and_all_members(self):
        chore = {
            "id": "c", "assignedTo": ["a", "b"],
            "schedules": {"a": {"recurrence": "daily"}, "b": {"recurrence": "daily"}},
            "memberStates": {"a": {"completed": True}, "b": {"pending": True}},
        }
        store = SimpleNamespace(data={"chores": [chore]}, async_schedule_save=Mock())
        service = ChoreTrackerLiteServices(SimpleNamespace(), store, "entry")
        with patch("custom_components.chore_tracker_lite.services.async_dispatcher_send"):
            await service.reset_chore(SimpleNamespace(data=SERVICE_SCHEMAS["reset_chore"]({
                "chore_id": "c", "member_ids": ["b"],
            })))
            self.assertTrue(chore["memberStates"]["a"]["completed"])
            self.assertFalse(chore["memberStates"]["b"]["pending"])
            chore["memberStates"]["b"]["pending"] = True
            await service.reset_chore(SimpleNamespace(data={"chore_id": "c", "member_id": "a"}))
            self.assertFalse(chore["memberStates"]["a"]["completed"])
            self.assertTrue(chore["memberStates"]["b"]["pending"])
            await service.reset_chore(SimpleNamespace(data={"chore_id": "c"}))
            self.assertFalse(chore["memberStates"]["b"]["pending"])
            with self.assertRaises(ServiceValidationError):
                await service.reset_chore(SimpleNamespace(data={"chore_id": "c", "member_ids": ["x"]}))
        with self.assertRaises(vol.Invalid):
            SERVICE_SCHEMAS["reset_chore"]({"chore_id": "c", "member_id": "a", "member_ids": ["b"]})

    async def test_reorder_supports_legacy_swap_and_new_move(self):
        store = SimpleNamespace(
            data={"chores": [{"id": name} for name in "abcd"]}, async_schedule_save=Mock(),
        )
        service = ChoreTrackerLiteServices(SimpleNamespace(), store, "entry")
        with patch("custom_components.chore_tracker_lite.services.async_dispatcher_send"):
            await service.reorder_chore(SimpleNamespace(data=SERVICE_SCHEMAS["reorder_chore"]({
                "chore_id": "a", "delta": 2,
            })))
            self.assertEqual([c["id"] for c in store.data["chores"]], list("cbad"))
            await service.reorder_chore(SimpleNamespace(data=SERVICE_SCHEMAS["reorder_chore"]({
                "chore_id": "d", "target_index": 0,
            })))
            self.assertEqual([c["id"] for c in store.data["chores"]], list("dcba"))
        for data in ({"chore_id": "a"}, {"chore_id": "a", "delta": 1, "target_index": 0}):
            with self.assertRaises(vol.Invalid):
                SERVICE_SCHEMAS["reorder_chore"](data)

    async def test_approval_setting_is_stored_without_dashboard_migration(self):
        store = SimpleNamespace(data={"settings": {}}, async_schedule_save=Mock())
        service = ChoreTrackerLiteServices(SimpleNamespace(), store, "entry")
        with patch("custom_components.chore_tracker_lite.services.async_dispatcher_send"):
            await service.set_settings(SimpleNamespace(data={"require_approval": True}))
        self.assertEqual(store.data["settings"], {"require_approval": True})
        self.assertNotIn("import_data", SERVICE_SCHEMAS)
        store.async_schedule_save.assert_called_once()

    async def test_events_preserve_caller_context_and_member_sensor_pending_count(self):
        chore = {"id": "c", "title": "Chore", "schedules": {"m": {"recurrence": "daily"}},
                 "assignedTo": ["m"], "memberStates": {}, "requireApproval": True}
        store = SimpleNamespace(
            data={"members": [{"id": "m", "name": "Member"}], "chores": [chore], "settings": {}},
            async_schedule_save=Mock(),
        )
        bus = SimpleNamespace(async_fire=Mock())
        service = ChoreTrackerLiteServices(SimpleNamespace(bus=bus), store, "entry")
        context = object()
        call = SimpleNamespace(data={"chore_id": "c", "member_id": "m"}, context=context)
        with patch("custom_components.chore_tracker_lite.services.async_dispatcher_send"):
            await service.toggle_chore(call)
            sensor = ChoreTrackerLiteMemberSensor(SimpleNamespace(entry_id="entry"), store, "m")
            self.assertEqual(sensor.extra_state_attributes["pending_count"], 1)
            await service.reject_chore(call)
            await service.toggle_chore(call)
            await service.approve_chore(call)
        names = [event.args[0] for event in bus.async_fire.call_args_list]
        self.assertEqual(names, [
            "chore_tracker_lite_chore_pending", "chore_tracker_lite_chore_rejected",
            "chore_tracker_lite_chore_pending", "chore_tracker_lite_chore_approved",
            "chore_tracker_lite_chore_completed", "chore_tracker_lite_all_done",
        ])
        self.assertTrue(all(event.kwargs["context"] is context for event in bus.async_fire.call_args_list))


if __name__ == "__main__":
    unittest.main()
