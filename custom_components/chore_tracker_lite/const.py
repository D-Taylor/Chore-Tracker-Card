"""Constants for the Family Chores integration."""

DOMAIN = "chore_tracker_lite"

STORAGE_KEY = DOMAIN
STORAGE_VERSION = 1

# Dispatcher signal fired whenever stored data changes, so entities refresh.
SIGNAL_DATA_UPDATED = f"{DOMAIN}_data_updated"

EVENT_CHORE_COMPLETED = f"{DOMAIN}_chore_completed"
EVENT_CHORE_PENDING = f"{DOMAIN}_chore_pending"
EVENT_CHORE_APPROVED = f"{DOMAIN}_chore_approved"
EVENT_CHORE_REJECTED = f"{DOMAIN}_chore_rejected"
EVENT_ALL_DONE = f"{DOMAIN}_all_done"
