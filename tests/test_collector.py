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
    packet["balance"] = {**CREDIT, "total_usd": "100.00"}
    assert collector.dispatch(paired, packet, NOW)["status"] == "ok"
    assert collector.load(path)["balance"] == packet["balance"]
    invalid = {**packet, "balance": {**packet["balance"], "remaining_usd": "100.01"}}
    assert collector.dispatch(paired, invalid, NOW)["status"] == "invalid_data"
    assert collector.load(path)["balance"] == packet["balance"]
    packet["balance"] = {**CREDIT, "total_usd": "200"}
    assert collector.dispatch(paired, {**packet, "identity": digest(PROJECT.lower())}, NOW)["status"] == "account_mismatch"
    assert collector.dispatch(paired, packet, NOW)["status"] == "ok"
    assert collector.load(path)["balance"] == packet["balance"]
    assert not (paired / SNAPSHOT).exists()


def test_openai_explicit_empty_grants_replace_amount_and_preserve_mixed_history(paired):
    path = paired / "glance/private/openai-api-credit/pro.browser.json"
    first = {**CREDIT, "total_usd": "100.00"}
    empty = {"observed_on": "2025-04-06", "no_grants": True}
    last = {**first, "observed_on": "2025-04-07"}
    packet = message(id=OPENAI, identity=digest(PROJECT), balance=first)
    assert collector.dispatch(paired, packet, NOW)["status"] == "ok"
    tomorrow = NOW + timedelta(days=1)
    assert collector.dispatch(paired, {**packet, "identity": digest("wrong"), "balance": empty},
                              tomorrow)["status"] == "account_mismatch"
    assert collector.load(path)["balance"] == first
    result = collector.dispatch(paired, {**packet, "balance": empty}, tomorrow)
    assert result["status"] == "ok" and result["last_success_at"] == result["attempted_at"]
    assert collector.load(path)["balance"] == empty
    error = collector.dispatch(paired, {**packet, "status": "invalid_data"}, tomorrow + timedelta(hours=1))
    assert error["last_success_at"] == result["last_success_at"]
    assert collector.load(path)["balance"] == empty
    assert collector.dispatch(paired, {**packet, "balance": last}, NOW + timedelta(days=2))["status"] == "ok"
    assert collector.load(path)["history"] == [first, empty, last]


def test_empty_grants_require_openai_only_and_exact_dated_marker(paired):
    packet = message(id=OPENAI, identity=digest(PROJECT))
    empty = {"observed_on": "2025-04-05", "no_grants": True}
    assert collector.dispatch(paired, message(balance=empty), NOW)["status"] == "invalid_data"
    for change in ({"no_grants": 1}, {"no_grants": False}, {"observed_on": None},
                   {"observed_on": "2025-04-06"}, {"observed_on": "2025-04-04"},
                   {"observed_on": "20250405"}, {"observed_on": "2025-02-29"},
                   {"remaining_usd": "0"}, {"expires_on": "2025-04-05"}):
        result = collector.dispatch(paired, {**packet, "balance": {**empty, **change}}, NOW)
        assert result["status"] == "invalid_data" and result["last_success_at"] is None


def test_isolated_writer_excludes_openai_and_rejects_in_flight_records(paired):
    folder = paired / "chatbrowser/collector"
    expected = digest(PROJECT)
    marker = folder / "openai-isolated.json"
    path = paired / "glance/private/openai-api-credit/pro.browser.json"
    packet = message(id=OPENAI, identity=expected, balance={**CREDIT, "total_usd": "100"})
    assert not collector.isolated_active(folder, expected)
    assert collector.dispatch(paired, packet, NOW)["status"] == "ok"
    before = path.read_bytes()
    collector.save(marker, {"expected": expected})
    assert collector.isolated_active(folder, expected)
    assert native(paired, SETTINGS) == {"ok": True, "sources": [{"id": AZURE}]}
    for stale in [packet, {**packet, "status": "auth_required"}]:
        assert native(paired, stale) == {"ok": False, "error": "source_unavailable"}
        assert path.read_bytes() == before
    assert native(paired, message())["status"] == "ok"
    marker.unlink()
    assert {"id": OPENAI, "expected": expected} in native(paired, SETTINGS)["sources"]
    assert native(paired, {**packet, "status": "timeout"})["status"] == "timeout"


@pytest.mark.parametrize("case", [
    "empty", "wrong", "extra", "duplicate", "symlink", "public", "directory", "oversize", "malformed"
])
def test_bad_isolated_marker_cannot_enable_a_second_writer_or_break_other_sources(paired, case):
    folder = paired / "chatbrowser/collector"
    marker = folder / "openai-isolated.json"
    expected = digest(PROJECT)
    if case == "directory":
        marker.mkdir()
    elif case == "symlink":
        marker.symlink_to(folder / "missing")
    elif case == "public":
        collector.save(marker, {"expected": expected})
        marker.chmod(0o644)
    elif case == "duplicate":
        collector.atomic(marker, ('{"expected":"unbound","expected":"' + expected + '"}').encode())
    elif case == "oversize":
        collector.atomic(marker, b" " * 1025 + json.dumps({"expected": expected}).encode())
    elif case == "malformed":
        collector.atomic(marker, b"{")
    else:
        collector.save(marker, {"empty": {}, "wrong": {"expected": digest("other")},
                                "extra": {"expected": expected, "active": True}}[case])
    with pytest.raises(ValueError):
        collector.isolated_active(folder, expected)
    assert native(paired, SETTINGS) == {"ok": True, "sources": [{"id": AZURE}]}
    assert not native(paired, message(id=OPENAI, identity=expected))["ok"]
    assert not (paired / "glance/private/openai-api-credit/pro.browser.json").exists()
    assert native(paired, message())["status"] == "ok"


def test_host_never_writes_through_a_symlink(paired):
    outside = paired / "other"
    outside.mkdir()
    (paired / "glance").symlink_to(outside, target_is_directory=True)
    assert native(paired, message()) == HOST_ERROR
    assert not list(outside.iterdir())


GEMINI = "gemini-api-free"
FREE_ID = "test-free-tier-1234"
FREE_PATH = Path("glance/private/gemini-api-free/free.browser.json")
MODEL = {"name": "Gemini 4 Hydrogen", "rpm": [0, 5], "tpm": [0, 250000], "rpd": [0, 20]}
QUOTA = {"tier": "free", "window_days": 1, "models": [
    MODEL, {"name": "Gemma 3 27B", "rpm": [1, 5], "tpm": None, "rpd": [10, None]},
]}
FREE_PACKET = {"op": "record", "client": CLIENT, "id": GEMINI, "status": "ok",
               "identity": digest(FREE_ID), "quota": QUOTA}


@pytest.fixture
def gemini(paired):
    collector.bind(paired, GEMINI, FREE_ID)
    assert native(paired, SETTINGS)["sources"][-1] == {"id": GEMINI, "expected": digest(FREE_ID)}
    assert FREE_ID not in (paired / "chatbrowser/collector/bindings.json").read_text()
    return paired


def test_project_quota_is_private_and_independent_from_money_snapshots(gemini):
    assert native(gemini, {**FREE_PACKET, "balance": CREDIT}) == HOST_ERROR
    assert native(gemini, message(quota=QUOTA)) == HOST_ERROR
    result = collector.dispatch(gemini, {**FREE_PACKET, "identity": digest(PROJECT)}, NOW)
    assert result["status"] == "account_mismatch" and result["last_success_at"] is None
    assert collector.load(gemini / FREE_PATH)["quota"] is None
    first = collector.dispatch(gemini, FREE_PACKET, NOW)
    assert first["status"] == "ok" and first["last_success_at"] == first["attempted_at"]
    assert (gemini / FREE_PATH).stat().st_mode & 0o777 == 0o600
    for status in collector.GEMINI_FAILURES - {"not_free", "account_mismatch"}:
        response = collector.dispatch(gemini, {**FREE_PACKET, "status": status}, NOW + timedelta(hours=1))
        assert collector.load(gemini / FREE_PATH) == {
            "schema": 1, "status": status, "attempted_at": response["attempted_at"],
            "last_success_at": first["last_success_at"], "quota": QUOTA,
        }
    assert not (gemini / SNAPSHOT).exists()


@pytest.mark.parametrize("change", [
    {"status": "not_free"}, {"status": "account_mismatch"}, {"identity": digest(PROJECT)},
])
def test_ineligible_project_invalidates_quota_even_after_timeout(gemini, change):
    assert collector.dispatch(gemini, FREE_PACKET, NOW)["status"] == "ok"
    for response in [change, {"status": "timeout"}]:
        result = collector.dispatch(gemini, {**FREE_PACKET, **response}, NOW)
        assert result["status"] == response.get("status", "account_mismatch")
        assert result["last_success_at"] is None and collector.load(gemini / FREE_PATH)["quota"] is None
    assert collector.dispatch(gemini, FREE_PACKET, NOW)["status"] == "ok"
    assert collector.load(gemini / FREE_PATH)["quota"] == QUOTA


@pytest.mark.parametrize("change", [
    {"tier": "paid"}, {"window_days": True}, {"window_days": 7}, {"project": FREE_ID},
    {"models": []}, {"models": [MODEL] * 101}, {"models": [MODEL, MODEL]}, {"models": [None]},
] + [{"models": [{**MODEL, **bad}]} for bad in [
    {"name": "Other"}, {"name": "Gemini <tag>"}, {"name": "Gemini " + "A" * 74},
    {"name": "Gemini\n"}, {"name": "Gemini 速率"}, {"url": FREE_ID},
    {"name": "Gemini " + "A" * 24}, {"name": "GeminiExtra"},
    {"name": "Gemini 123456789"}, {"name": "Gemma v123456789012x"},
    {"name": "Gemini Project"}, {"name": "Gemini /projects/example"},
    {"name": "Gemini Project ID 314"}, {"name": "Gemini Project-ID.bin"}, {"name": "Gemini projectId"},
    {"tpm": [True, 1]}, {"rpd": [0.0, 1]}, {"rpm": [1, "2"]}, {"rpd": [0, 10**12 + 1]},
    {"rpm": [None, 1]}, {"rpd": [-1, None]}, {"rpm": [1]}, {"rpm": [1, 2, 3]},
    {"rpm": None, "tpm": [0, 0], "rpd": [0, 0]},
]])
def test_invalid_quota_preserves_last_measurement(gemini, change):
    first = collector.dispatch(gemini, FREE_PACKET, NOW)
    broken = {**FREE_PACKET, "quota": {**QUOTA, **change}}
    assert collector.dispatch(gemini, broken, NOW + timedelta(hours=2))["status"] == "invalid_data"
    state = collector.load(gemini / FREE_PATH)
    assert state["quota"] == QUOTA and state["last_success_at"] == first["last_success_at"]


def test_model_date_suffix_still_allowed(gemini):
    model = {**MODEL, "name": "Gemini Preview 20261215"}
    packet = {**FREE_PACKET, "quota": {**QUOTA, "models": [model]}}
    assert collector.dispatch(gemini, packet, NOW)["status"] == "ok"


def test_only_gemini_records_can_exceed_4_kib(gemini):
    models = [{**MODEL, "name": f"Gemini {i} " + ("X" * 9 + " ") * 6 + "X" * 10,
               "rpm": [10**12, 10**12], "tpm": [10**12, 10**12], "rpd": [10**12, 10**12]}
              for i in range(100)]
    large = {**FREE_PACKET, "quota": {**QUOTA, "models": models}}
    assert 4096 < len(json.dumps(large)) < 32768
    assert native(gemini, large)["status"] == "ok"
    assert collector.load(gemini / FREE_PATH)["quota"]["models"] == models
    for packet, padding in [(SETTINGS, 4096), (message(), 4096), (FREE_PACKET, 32768)]:
        assert native(gemini, frame(json.dumps(packet).encode() + b" " * padding)) == HOST_ERROR


ULTRA = "gemini-ultra-credit"
ULTRA_PATH = Path("glance/private/gemini-ultra-credit/ultra.browser.json")
ACCOUNT_DIGEST = digest("fixture@example.invalid")
GRANT_TIME = datetime(2026, 12, 15, 5, tzinfo=timezone.utc)
GRANT = {"month": "2026-12", "monthly_usd": 40, "expires_on": "2027-12-15",
         "applied": False, "billing_available": False}
ULTRA_PACKET = {"op": "record", "client": CLIENT, "id": ULTRA, "status": "ok",
                "identity": ACCOUNT_DIGEST, "grant": GRANT}


@pytest.fixture
def ultra(gemini):
    collector.bind(gemini, ULTRA, ACCOUNT_DIGEST)
    assert native(gemini, SETTINGS)["sources"][-1] == {"id": ULTRA, "expected": ACCOUNT_DIGEST}
    return gemini


def test_ultra_only_binds_a_digest_and_never_saves_account_identifiers(ultra):
    for value in ("fixture@example.invalid", ACCOUNT_DIGEST.upper(), ACCOUNT_DIGEST[:-1], digest("wrong")):
        with pytest.raises(ValueError):
            collector.bind(ultra, ULTRA, value)
    for packet in [{**ULTRA_PACKET, "balance": CREDIT}, {**ULTRA_PACKET, "quota": QUOTA},
                   {**ULTRA_PACKET, "account": "PRIVATE_CANARY"}, {**FREE_PACKET, "grant": GRANT}]:
        assert native(ultra, packet) == HOST_ERROR
    assert native(ultra, frame(json.dumps(ULTRA_PACKET).encode() + b" " * 4096)) == HOST_ERROR
    assert not (ultra / ULTRA_PATH).exists()
    saved = collector.dispatch(ultra, ULTRA_PACKET, GRANT_TIME)
    assert saved["status"] == "ok"
    path = ultra / ULTRA_PATH
    assert path.stat().st_mode & 0o777 == 0o600
    assert collector.load(path) == {"schema": 1, "status": "ok", "grant": GRANT,
                                    "attempted_at": saved["attempted_at"], "last_success_at": saved["attempted_at"]}
    assert not (ultra / FREE_PATH).exists()
    assert ACCOUNT_DIGEST not in json.dumps(saved) + path.read_text()


@pytest.mark.parametrize("change", [
    {"month": "2026-11"}, {"month": "2026-13"}, {"month": "2027-01"}, {"month": None},
    {"expires_on": "2026-12-14"}, {"expires_on": "2027-02-29"}, {"expires_on": "20271215"},
    {"expires_on": 20271215}, {"monthly_usd": 40.0}, {"monthly_usd": 41}, {"monthly_usd": "$40"},
    {"applied": True}, {"billing_available": 0}, {"applied": 0}, {"applied": None},
    {"account": "PRIVATE_CANARY"}, {"remaining_usd": 40},
])
def test_invalid_ultra_grant_erases_unverified_state(ultra, change):
    assert collector.dispatch(ultra, ULTRA_PACKET, GRANT_TIME)["status"] == "ok"
    result = collector.dispatch(ultra, {**ULTRA_PACKET, "grant": {**GRANT, **change}}, GRANT_TIME)
    assert result["status"] == "invalid_data" and result["last_success_at"] is None
    assert collector.load(ultra / ULTRA_PATH)["grant"] is None


def test_ultra_temporary_failure_account_change_and_new_month(ultra):
    for applied in [False, True]:
        grant = {**GRANT, "applied": applied, "billing_available": True}
        first = collector.dispatch(ultra, {**ULTRA_PACKET, "grant": grant}, GRANT_TIME)
        assert first["status"] == "ok"
        timeout = {**ULTRA_PACKET, "status": "timeout"}
        outage = collector.dispatch(ultra, timeout, GRANT_TIME + timedelta(days=1))
        assert outage["last_success_at"] == first["last_success_at"]
        assert collector.load(ultra / ULTRA_PATH)["grant"] == grant
        changed = collector.dispatch(ultra, {**ULTRA_PACKET, "identity": digest("wrong")}, GRANT_TIME)
        assert changed["status"] == "account_mismatch" and changed["last_success_at"] is None
        assert collector.load(ultra / ULTRA_PATH)["grant"] is None
    collector.dispatch(ultra, ULTRA_PACKET, GRANT_TIME)
    new_month = datetime(2026, 12, 31, 16, tzinfo=timezone.utc)
    assert collector.dispatch(ultra, timeout, new_month)["last_success_at"] is None
    assert collector.load(ultra / ULTRA_PATH)["grant"] is None
