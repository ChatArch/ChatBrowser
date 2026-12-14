"""Local native-messaging protocol and the private Glance snapshot contract."""
from datetime import date, datetime, timedelta, timezone
import hashlib
from io import BytesIO
import json
from pathlib import Path
import struct

import pytest

pytest.importorskip("fcntl")
from chatbrowser import collector


AZURE = "azure-student-credit"
OPENAI = "openai-api-credit"
SUB = "ABCD1234-0000-4444-8000-000000000001"
PROJECT = "proj_MixedCaseFixture"
CLIENT = "fedcba98-1234-4aaa-bbbb-000000000000"
SETTINGS = {"op": "settings", "client": CLIENT}
NOW = datetime(2025, 4, 4, 16, 2, tzinfo=timezone.utc)
CREDIT = {"total_usd": "80.00", "remaining_usd": "63.45",
          "observed_on": "2025-04-05", "expires_on": "2025-08-06"}
SNAPSHOT = Path("glance/private/azure-student-credit/students.browser.json")
PAIR = Path("chatbrowser/collector/paired.json")
HOST_ERROR = {"ok": False, "error": "host_error"}


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def message(**overrides):
    return {"op": "record", "client": CLIENT, "id": AZURE, "status": "ok",
            "identity": digest(SUB.lower()), "balance": CREDIT, **overrides}


def frame(data):
    return struct.pack("=I", len(data)) + data


def native(home, request):
    raw = request if isinstance(request, bytes) else frame(json.dumps(request).encode())
    output = BytesIO()
    assert collector.serve(home, collector.ORIGIN, BytesIO(raw), output) == 0
    data = output.getvalue()
    assert struct.unpack("=I", data[:4]) == (len(data) - 4,)
    return json.loads(data[4:])


@pytest.fixture
def bound(tmp_path):
    collector.bind(tmp_path, AZURE, SUB)
    collector.bind(tmp_path, OPENAI, PROJECT)
    return tmp_path


@pytest.fixture
def paired(bound):
    assert native(bound, SETTINGS) == {
        "ok": True, "sources": [{"id": AZURE}, {"id": OPENAI, "expected": digest(PROJECT)}],
    }
    return bound


def test_only_known_extension_may_send_a_message(bound):
    output = BytesIO()
    assert collector.serve(bound, "chrome-extension://different/",
                           BytesIO(frame(json.dumps(SETTINGS).encode())), output) != 0
    assert output.getvalue() == b""
    assert not (bound / PAIR).exists()


@pytest.mark.parametrize("packet", [
    b"", b"\x01", frame(b""), struct.pack("=I", 4097), frame(b'{"op":"settings"}')[:-1],
    frame(b"\xff"), frame(b"["), frame(b'["PRIVATE_CANARY"]'),
])
def test_native_framing_rejects_malformed_input(bound, packet):
    assert native(bound, packet) == HOST_ERROR
    assert not (bound / PAIR).exists()
    assert not (bound / SNAPSHOT).exists()


def test_invalid_first_message_cannot_claim_pairing(bound):
    for packet in (message(), {**SETTINGS, "client": "-" * 36}, {**SETTINGS, "secret": "PRIVATE_CANARY"}):
        assert native(bound, packet) == HOST_ERROR
        assert not (bound / PAIR).exists()
    assert native(bound, SETTINGS)["ok"]


def test_paired_profile_is_pinned_and_raw_ids_never_leave_the_host(paired):
    other = "aaaaaaaa-bbbb-4444-8888-333333333333"
    for packet in (SETTINGS, message()):
        assert native(paired, {**packet, "client": other}) == {"ok": False, "error": "wrong_profile"}
    assert not (paired / SNAPSHOT).exists()
    collector.bind(paired, AZURE, SUB.lower())
    with pytest.raises(ValueError):
        collector.bind(paired, OPENAI, PROJECT.lower())
    assert native(paired, SETTINGS)["ok"]
    for path in [paired / PAIR, paired / "chatbrowser/collector/bindings.json"]:
        assert path.stat().st_mode & 0o777 == 0o600
        assert not any(raw in path.read_text() for raw in (SUB, SUB.lower(), PROJECT, CLIENT))


def test_identity_mismatch_never_supplies_a_new_balance(paired):
    first = collector.dispatch(paired, message(identity=digest("wrong")), NOW)
    assert first["status"] == "account_mismatch"
    result = collector.load(paired / SNAPSHOT)
    assert result["balance"] is None and result["history"] == [] and result["last_success_at"] is None
    assert collector.dispatch(paired, message(), NOW)["status"] == "ok"
    for value in [None, SUB, digest(PROJECT), digest(SUB)]:
        response = collector.dispatch(paired, message(identity=value, balance={**CREDIT, "remaining_usd": "0"}), NOW)
        assert response["status"] == "account_mismatch"
        assert collector.load(paired / SNAPSHOT)["balance"] == CREDIT


def test_unregistered_source_or_untrusted_metadata_cannot_write(paired):
    for packet in [message(id="../unknown"), message(url="PRIVATE_CANARY"),
                   message(access_token="PRIVATE_CANARY"), message(status="PRIVATE_CANARY")]:
        assert native(paired, packet) == HOST_ERROR
    assert not (paired / SNAPSHOT).exists()
    response = native(paired, message(balance={**CREDIT, "cookie": "PRIVATE_CANARY"}))
    assert response["status"] == "invalid_data"
    assert "PRIVATE_CANARY" not in json.dumps(response) + (paired / SNAPSHOT).read_text()


@pytest.mark.parametrize("changes", [
    {"remaining_usd": "-1"}, {"remaining_usd": "80.01"}, {"remaining_usd": "1e-4"},
    {"total_usd": "NaN"}, {"total_usd": 80}, {"total_usd": "0"}, {"remaining_usd": "0.001"},
    {"observed_on": "2025-04-06"}, {"observed_on": "20250405"}, {"observed_on": "2025-02-30"},
    {"expires_on": "2025-04-04"},
])
def test_invalid_row_cannot_replace_a_good_result(paired, changes):
    collector.dispatch(paired, message(), NOW)
    result = collector.dispatch(paired, message(balance={**CREDIT, **changes}), NOW)
    assert result["status"] == "invalid_data"
    assert collector.load(paired / SNAPSHOT)["balance"] == CREDIT


def test_errors_preserve_the_last_good_snapshot_and_recovery_is_immediate(paired):
    first = collector.dispatch(paired, message(), NOW)
    assert first["status"] == "ok" and first["last_success_at"] == "2025-04-04T16:02:00Z"
    path = paired / SNAPSHOT
    assert path.stat().st_mode & 0o777 == 0o600
    assert path.parent.stat().st_mode & 0o777 == 0o700
    for error in ["auth_required", "account_mismatch", "invalid_data", "network_error", "timeout", "browser_error"]:
        packet = {"op": "record", "client": CLIENT, "id": AZURE, "status": error}
        response = collector.dispatch(paired, packet, NOW + timedelta(hours=1))
        assert response["status"] == error and response["last_success_at"] == first["attempted_at"]
        assert collector.load(path) == {
            "schema": 1, "status": error, "attempted_at": "2025-04-04T17:02:00Z",
            "last_success_at": first["attempted_at"], "balance": CREDIT, "history": [CREDIT],
        }
    newer = {**CREDIT, "remaining_usd": "62.15"}
    response = collector.dispatch(paired, message(balance=newer), NOW + timedelta(hours=2))
    assert response["status"] == "ok"
    assert response["last_success_at"] == response["attempted_at"] == "2025-04-04T18:02:00Z"
    assert collector.load(path)["history"] == [newer]


def test_observation_history_is_ordered_bounded_and_not_rolled_back(paired):
    rows = [{**CREDIT, "observed_on": (date(2025, 1, 1) + timedelta(days=i)).isoformat()} for i in range(94)]
    for row in rows:
        assert collector.dispatch(paired, message(balance=row), NOW)["status"] == "ok"
    assert collector.dispatch(paired, message(balance=rows[0]), NOW)["status"] == "invalid_data"
    state = collector.load(paired / SNAPSHOT)
    assert state["history"] == rows[-90:]
    assert state["balance"] == rows[-1]


def test_only_the_configured_project_and_grant_are_accepted(paired):
    path = paired / "glance/private/openai-api-credit/pro.browser.json"
    packet = message(id=OPENAI, identity=digest(PROJECT))
    assert collector.dispatch(paired, packet, NOW)["status"] == "invalid_data"
    packet["balance"] = {**CREDIT, "total_usd": "200"}
    assert collector.dispatch(paired, {**packet, "identity": digest(PROJECT.lower())}, NOW)["status"] == "account_mismatch"
    assert collector.dispatch(paired, packet, NOW)["status"] == "ok"
    assert collector.load(path)["balance"] == packet["balance"]
    assert not (paired / SNAPSHOT).exists()


def test_host_never_writes_through_a_symlink(paired):
    outside = paired / "other"
    outside.mkdir()
    (paired / "glance").symlink_to(outside, target_is_directory=True)
    assert native(paired, message()) == HOST_ERROR
    assert not list(outside.iterdir())
