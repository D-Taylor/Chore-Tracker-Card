"""Tests for card event validation and forwarding."""

import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from custom_components.chore_tracker.services import (
    CARD_EVENT_SCHEMAS,
    ChoreTrackerServices,
    SERVICE_SCHEMAS,
    async_register_services,
)
from homeassistant.core import Context, HomeAssistant, callback
from homeassistant.exceptions import Unauthorized
import voluptuous as vol


class CardEventTests(unittest.IsolatedAsyncioTestCase):
    def test_card_payloads_are_accepted(self):
        examples = {
            "chore_tracker_chore_pending": {"member": "Alex", "chore": "Dishes"},
            "chore_tracker_chore_completed": {
                "member": "Alex", "chore": "Dishes", "points": 5, "dollars": 0.5,
            },
            "chore_tracker_all_done": {
                "member": "Alex", "total_points": 5, "total_dollars": 0.5,
            },
            "chore_tracker_streak_bonus": {"member": "Alex", "days": 7, "points": 5},
            "chore_tracker_reward_redeemed": {
                "member": "Alex", "reward": "Movie", "points": 5, "points_remaining": 0,
            },
            "chore_tracker_cash_out": {"member": "Alex", "amount": 1.5},
            "chore_tracker_balance_adjusted": {
                "member": "Alex", "points_change": -1, "dollars_change": -0.5,
                "points": 4, "dollars": 1,
            },
            "chore_tracker_streak_adjusted": {"member": "Alex", "from": 2, "to": 1},
        }
        self.assertEqual(set(examples), set(CARD_EVENT_SCHEMAS))
        for event, payload in examples.items():
            with self.subTest(event=event):
                result = SERVICE_SCHEMAS["fire_card_event"](
                    {"event_type": event, "event_data": payload}
                )
                self.assertEqual(result["event_data"], payload)

    def test_rejects_unrelated_or_invalid_events(self):
        schema = SERVICE_SCHEMAS["fire_card_event"]
        for data in (
            {"event_type": "homeassistant_stop", "event_data": {}},
            {"event_type": "chore_tracker_chore_pending", "event_data": {"member": "Alex"}},
            {"event_type": "chore_tracker_cash_out", "event_data": {"member": "Alex", "amount": "invalid"}},
            {"event_type": "chore_tracker_chore_pending", "event_data": {
                "member": "Alex", "chore": "Dishes", "unexpected": True,
            }},
        ):
            with self.subTest(data=data), self.assertRaises(vol.Invalid):
                schema(data)

    async def test_control_permission_and_context(self):
        permission = Mock(return_value=True)
        user = SimpleNamespace(permissions=SimpleNamespace(check_entity=permission))
        hass = SimpleNamespace(
            auth=SimpleNamespace(async_get_user=AsyncMock(return_value=user)),
            bus=SimpleNamespace(async_fire=Mock()),
        )
        services = ChoreTrackerServices(hass, None, "entry")
        context = Context(user_id="non-admin-user")
        call = SimpleNamespace(
            data={"event_type": "chore_tracker_chore_pending",
                  "event_data": {"member": "Alex", "chore": "Dishes"}},
            context=context,
        )
        registry = SimpleNamespace(async_get_entity_id=Mock(return_value="sensor.chore_tracker_data"))
        with patch("custom_components.chore_tracker.services.er.async_get", return_value=registry):
            await services.fire_card_event(call)
            hass.bus.async_fire.assert_called_once_with(
                "chore_tracker_chore_pending", call.data["event_data"], context=context
            )
            permission.assert_called_with("sensor.chore_tracker_data", "control")
            permission.return_value = False
            with self.assertRaises(Unauthorized):
                await services.fire_card_event(call)
            self.assertEqual(hass.bus.async_fire.call_count, 1)

    async def test_registered_action_fires_event(self):
        hass = HomeAssistant(tempfile.gettempdir())
        async_register_services(hass, ChoreTrackerServices(hass, None, "entry"))
        events = []

        @callback
        def receive_event(event):
            events.append(event)

        hass.bus.async_listen("chore_tracker_chore_pending", receive_event)
        payload = {"member": "Alex", "chore": "Dishes"}
        await hass.services.async_call(
            "chore_tracker", "fire_card_event",
            {"event_type": "chore_tracker_chore_pending", "event_data": payload},
            blocking=True,
        )
        await hass.async_block_till_done()
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].data, payload)


if __name__ == "__main__":
    unittest.main()
