# Chore Tracker Lite

A Home Assistant custom card for tracking family chores as a simple shared checklist — synced across every device and HA user in your home.

![Chore Tracker Lite](images/screenshot.png)

## Features

- **Family Members** — Add any number of family members with custom avatars
- **Assigned Chores** — Create chores and assign them to one or multiple members
- **Recurrence** — One-time, daily, weekdays, selected weekdays, every two weeks, or monthly, set separately for each person
- **Optional Approval** — Require parent approval for every chore or only selected chores
- **Day-Scheduled Chores** — A chore set for Tuesday and Wednesday only appears on those days; daily and weekday chores reset at your local midnight
- **One-off Changes** — Move, skip or add a chore for a single day, per person, without editing its schedule
- **Visual Editor** — Configure title and password right in the dashboard UI editor, no YAML needed
- **Instant Cross-device Sync** — Data lives in Home Assistant: every device updates live and checking off a chore never reloads the dashboard
- **Admin Console** — Parent console (password-gated) for managing members and chores
- **Safe Deletes** — Destructive buttons require a second confirming tap
- **Auto Emoji** — Chores automatically get matching emoji icons based on their name, with manual override
- **HA Theme Support** — Uses your Home Assistant theme (works with light, dark, and glass themes)

## Installation

Chore Tracker Lite is a Home Assistant **integration that bundles its own card**. All chore data lives in Home Assistant itself, so checking off a chore never reloads the dashboard, and every device updates instantly.

### HACS (recommended)
1. HACS → ⋮ → **Custom repositories** → add `https://github.com/D-Taylor/Chore-Tracker-Card` with category **Integration**
2. Install **Chore Tracker Lite**, then **restart Home Assistant**
3. Settings → Devices & services → **Add integration** → **Chore Tracker Lite**
4. Add the card to a dashboard (`type: custom:chore-tracker-lite-card`). The card resource is registered for you.

### Recommended: keep the data sensor out of the recorder
`sensor.chore_tracker_lite_data` holds the whole dataset in its attributes. Excluding it keeps your database small (the per-member sensors are small and worth recording):

```yaml
recorder:
  exclude:
    entities:
      - sensor.chore_tracker_lite_data
```

### Entities
| Entity | State | Attributes |
| --- | --- | --- |
| `sensor.chore_tracker_lite_data` | number of chores | members, chores, approval settings, today, IDs of chores due today (overall and per member), and the 7-day schedule |
| `sensor.chore_tracker_lite_<member>` | chores done today | `member_id`, `chores_total`, `chores_done`, `all_done`, `pending_count` |

Every action the card takes goes through a service under `chore_tracker_lite.*` (`toggle_chore`, `approve_chore`, `reject_chore`, `reset_chore`, `reorder_chore`, `set_settings`, `add_chore`, `update_chore`, `delete_chore`, `reschedule_chore`, `undo_reschedule`, `add_member`, `update_member`, `delete_member`), so automations and scripts can drive it too. `reset_chore` accepts an optional `member_id` or `member_ids` list, and resets all assigned members if neither is supplied. `reorder_chore` accepts either a zero-based `target_index` or the legacy `delta` swap offset.

## Configuration

```yaml
type: custom:chore-tracker-lite-card
title: Family Chores
admin_password: "yourpassword"
```

| Option | Default | Description |
| --- | --- | --- |
| `title` | `Chore Tracker Lite` | Card title shown in the header |
| `admin_password` | `1234` | Password for the admin console |

The card is English-only. An existing `language` option is ignored.

## How data is stored and synced

All chore data lives in Home Assistant's own storage (`.storage/chore_tracker_lite`), not in your dashboard:

- **Shared** across every HA user account and device — parents, kids, phones, wall tablets
- **Live**: every change is pushed to all open cards through `sensor.chore_tracker_lite_data`, so other devices update within a moment
- **No dashboard reloads**: the card saves through the `chore_tracker_lite.*` services, never by rewriting the dashboard config
- **Runs without a browser**: daily resets happen in Home Assistant itself, and are caught up at startup if HA was off at midnight
- **Backed up** with your normal Home Assistant backups

Chore Tracker Lite uses separate storage and does not import data from another
integration or from dashboard card configuration.

## Admin Console

The card's admin password is a convenience lock, not a security boundary: it
is stored in the dashboard configuration and checked in the browser. The
integration's services do not enforce this password — anyone who can call
`chore_tracker_lite.*` services directly bypasses it.

Click the ⚙️ gear icon and enter the admin password to:

- Add / edit / delete family members
- Add / edit / delete chores
- Assign chores to one or multiple members
- Set each member's schedule for a chore (including every two weeks and monthly)
- Require approval globally or on selected chores; approve or reject requests
- Reset completion or pending status for selected members

Deleting requires a second confirming tap, so a stray finger can't wipe anything.
To open the admin console from a dashboard link, add `?chore_tracker_lite_admin=1`.

## Recurring & day-scheduled chores

Every assigned person has their own schedule for a chore, so two people can do
the same chore on different days. In the chore's edit form, each ticked member
gets their own recurrence setting. A newly ticked member starts with a copy of
an assigned member's schedule, and **Copy from…** matches any other. A chore
with nobody assigned has no schedule.

| Setting | Shows up |
| --- | --- |
| One-time / No reset | Until checked off |
| Daily | Every day, resets at local midnight |
| Weekdays (Mon–Fri) | Mon–Fri only |
| Only on chosen days | Only on the days you tick |
| Every 2 weeks | Every 14 days from the selected start date |
| Monthly | On a date, or on an occurrence of a weekday within the month |

So a chore set for **Tue + Wed** is simply absent from everyone's list on Monday, Thursday, Friday, and the weekend — no clutter, and the "2 of 5 done" progress counts only what's actually due today.

For monthly dates beyond the end of a shorter month, the chore falls on that
month's last day. A monthly weekday can be the first, second, third, fourth, or
last occurrence of that weekday.

In `add_chore` and `update_chore`, the recurrence fields apply to everyone
assigned. Use `schedules`, keyed by member ID, to set them per person:

```yaml
action: chore_tracker_lite.update_chore
data:
  chore_id: "1a2b3c4d"
  schedules:
    "5e6f7a8b":
      recurrence: weekly
      recurrence_days: [2, 4]
```

Chores saved by earlier versions are converted at startup: each assigned member
receives a copy of the chore's schedule. Take a Home Assistant backup before
upgrading, because an earlier version can't read the converted schedules.

## One-off changes

In the admin console, open **Members** and tap a name to see that person's next
seven days (today included).

- Tap a chore to **move** it to another day, **skip** it once, or **undo** an earlier change. For shared chores, tick **Everyone on this chore** to change it for all of them.
- Tap **＋** on a day to add any recurring chore, including one the person isn't usually assigned.

The chore's regular schedule is not changed. One-time chores can't be moved, and
a chore already done or awaiting approval today can't be moved or skipped.
Changing a person's regular schedule drops their moves and skips but keeps added
days. Unassigning someone drops their changes for that chore.

Automations can use `reschedule_chore` with `from` and `to` (move), only `from`
(skip) or only `to` (add). Omit `member_ids` to change it for everyone on the chore:

```yaml
action: chore_tracker_lite.reschedule_chore
data:
  chore_id: "1a2b3c4d"
  from: "2027-01-07"
  to: "2027-01-08"
```

## Approval and automations

Approval can be required for every chore from the admin console, or selected
individually when editing a chore. A check-off on an approval-required chore
becomes a pending request; an admin can approve or reject it. The integration
fires Home Assistant events for `chore_tracker_lite_chore_pending`,
`chore_tracker_lite_chore_approved`, `chore_tracker_lite_chore_rejected`,
`chore_tracker_lite_chore_completed`, and `chore_tracker_lite_all_done`.

## Emoji matching

Chores are automatically matched to emoji based on keywords in the title (e.g., "vacuum" → 🧹, "dishes" → 🍽️, "laundry" → 👕); unmatched chores use 📋. If the emoji field is blank when you save a chore in the admin console, the match is saved as the chore's emoji. It does not change when you later rename the chore; clear the field and save to pick again. Use **Pick emoji** or type an emoji to choose your own. Chores without a saved emoji (created by an earlier version or by a service call) still display a match, and the edit form fills it in so that saving keeps it.

The searchable picker uses the bundled [Emoji Mart](https://github.com/missive/emoji-mart) Unicode emoji catalog and works without an internet connection. Picker labels and search terms are in English.

## Theme support

The card follows your active HA theme via standard CSS variables and renders inside a real `ha-card` element, so themed backgrounds, blur, and glass effects apply. The header is Navy Blue (`#003366`) with Light Blue accents (`#0288D1` / `#4FC3F7`).

## Credits

Originally based on [Chore Tracker Card](https://github.com/jrdutch/Chore-Tracker-Card) by jrdutch. See [LICENSE](LICENSE).
