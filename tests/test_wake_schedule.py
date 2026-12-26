"""Synthetic native status receipts. No profiles, browser or filesystem required."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone

import pytest

from chatbrowser.wake_schedule import due_sources

DAILY = datetime(2027, 1, 1, 9, tzinfo=timezone(timedelta(hours=8)))
NOW = DAILY + timedelta(hours=3)
GRACE = timedelta(seconds=30)
WEB = "gemini-web"
FREE = "gemini-api-free"
ULTRA = "gemini-ultra-credit"
AZURE = "azure-student-credit"
OPENAI = "openai-api-credit"


def receipt(when, state="ok", **fields):
    stamp = when.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if when else None
    return {"bound": True, "attempted_at": stamp, "status": state, "last_success_at": None, **fields}


def main(*sources, now=NOW, paired=True):
    return due_sources("collector", {"paired": paired, "sources": list(sources)}, now)


def test_paired_and_bound_are_both_required():
    for unset in (None, False, 1, "true"):
        old = receipt(NOW - timedelta(days=3), source=FREE)
        assert not main(old, paired=unset)
        assert not main(dict(old, bound=unset))
        assert not due_sources(WEB, dict(old, paired=unset), NOW)
        assert not due_sources(WEB, dict(old, paired=True, bound=unset), NOW)
    assert not main(None, {}, receipt(DAILY, source="unexpected"), receipt(DAILY, source=WEB))
    assert not due_sources("collector", {"paired": True, "sources": "unexpected"}, NOW)


def test_no_wake_for_invalid_channel_or_naive_clock():
    with pytest.raises(ValueError):
        due_sources("other", {}, NOW)
    with pytest.raises(ValueError):
        due_sources(WEB, {}, NOW.replace(tzinfo=None))


@pytest.mark.parametrize("state", ["ok", "invalid_data", "network_error"])
def test_personal_profile_uses_attempt_time_and_half_hour_grace(state):
    value = receipt(NOW, state, paired=True, last_success_at="2020-01-01T10:00:00Z")
    before = deepcopy(value)
    when = NOW + timedelta(minutes=30) + GRACE
    assert due_sources(WEB, value, when - timedelta(seconds=1)) == []
    assert due_sources(WEB, value, when) == [WEB]
    assert value == before


@pytest.mark.parametrize("state", ["account_mismatch", "auth_error"])
def test_personal_identity_errors_do_not_trigger_repeated_half_hour_wakes(state):
    value = receipt(NOW, state, paired=True)
    assert due_sources(WEB, value, NOW + timedelta(hours=23)) == []
    assert due_sources(WEB, value, NOW + timedelta(days=1) + GRACE) == [WEB]


def test_pending_and_future_receipts():
    assert due_sources(WEB, receipt(None, "pending", paired=True), NOW) == [WEB]
    assert main(receipt(None, "pending", source=OPENAI)) == [OPENAI]
    future = receipt(NOW + timedelta(hours=2), source=FREE)
    assert main(future) == []
    assert due_sources(WEB, dict(future, paired=True), NOW) == []
    for bad in ("not a date", "2020-01-01T00:00:00", None, 1):
        assert not main(dict(future, attempted_at=bad))


def test_beijing_daily_boundary_includes_grace_and_overrides_hourly_work():
    previous = DAILY - timedelta(seconds=1)
    rows = [receipt(previous, source=source) for source in (AZURE, OPENAI, FREE, ULTRA)]
    assert not main(*rows, now=previous)
    assert not main(*rows, now=DAILY + GRACE - timedelta(seconds=1))
    assert not main(receipt(DAILY - timedelta(hours=2), source=FREE), now=DAILY)
    at_boundary = (DAILY + GRACE).astimezone(timezone(timedelta(hours=-7)))
    assert main(*rows, now=at_boundary) == [AZURE, OPENAI, FREE, ULTRA]
    assert not main(*(receipt(DAILY, source=row["source"]) for row in rows), now=at_boundary)
    assert main(receipt(DAILY - timedelta(days=2), source=ULTRA), now=previous) == [ULTRA]


def test_hourly_quota_does_not_cause_other_grants_to_wake_early():
    last = NOW - timedelta(hours=1)
    rows = [receipt(last, source=source) for source in (AZURE, OPENAI, FREE, ULTRA)]
    assert main(*rows, now=NOW + GRACE - timedelta(seconds=1)) == []
    assert main(*rows, *rows, now=NOW + GRACE) == [FREE]


@pytest.mark.parametrize("state", ["network_error", "invalid_data", "availability_redirect", "browser_error", "timeout"])
def test_hourly_recovery_only_for_google_and_no_short_retries(state):
    rows = [receipt(NOW, state, source=source) for source in (FREE, ULTRA, AZURE, OPENAI)]
    for minutes in (5, 30, 60):
        assert main(*rows, now=NOW + timedelta(minutes=minutes)) == []
    assert main(*rows, now=NOW + timedelta(hours=1) + GRACE) == [FREE, ULTRA]


@pytest.mark.parametrize("state", ["account_mismatch", "auth_required", "not_free", "permission_required"])
def test_main_identity_failures_wait_for_the_next_daily_check(state):
    row = receipt(DAILY, state, source=FREE)
    assert not main(row)
    assert main(row, now=DAILY + timedelta(days=1) + GRACE) == [FREE]
