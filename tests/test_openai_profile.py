"""No live browser, browser profile, network, or user identity in these tests."""
import os
import sys
from datetime import datetime
from types import SimpleNamespace

import pytest

if sys.platform not in ("linux", "darwin"):
    pytest.skip("Chrome native host platforms", allow_module_level=True)

from chatbrowser import collector, openai_profile as grants


@pytest.fixture
def bound(tmp_path):
    folder = tmp_path / "chatbrowser/collector"
    collector.save(folder / "bindings.json", {grants.KIND: "a" * 64})
    return tmp_path, folder, tmp_path / "glance/private/openai-api-credit/pro.browser.json"


def empty():
    return {"status": "ok", "identity": "a" * 64,
            "balance": {"observed_on": datetime.now(collector.LOCAL).date().isoformat(), "no_grants": True}}


def test_manual_login_uses_separate_profile_only(bound, monkeypatch):
    home, folder, sink = bound
    calls = []
    monkeypatch.setattr(grants, "_chrome", lambda: "chrome")
    monkeypatch.setattr(grants.subprocess, "Popen", lambda args, **kw: calls.append(args))
    assert grants.login(home)["status"] == "login_opened"
    args, = calls
    assert "--app=" + grants.PROJECTS in args and f"--user-data-dir={folder.parent}/openai-profile" in args
    assert all("debug" not in arg for arg in args)
    assert not sink.exists() and not (folder / grants.MARKER).exists()


def test_dry_run_and_writer_transfer_and_failure(bound, monkeypatch):
    home, folder, sink = bound
    monkeypatch.setattr(grants, "_read", lambda *_: empty())
    assert not grants.check(home)["published"] and not sink.exists()
    result = grants.check(home, activate=True)
    assert result["active"] and result["published"] and result["status"] == "ok"
    assert "identity" not in result
    assert collector.isolated_active(folder, "a" * 64)
    prior = collector.load(sink)
    monkeypatch.setattr(grants, "_read", lambda *_: {"status": "auth_required"})
    assert grants.check(home)["status"] == "auth_required"
    now = collector.load(sink)
    assert prior["history"] == now["history"] and prior["last_success_at"] == now["last_success_at"]
    assert grants.disable(home)["active"] is False and not (folder / grants.MARKER).exists()
    assert collector.load(sink) == now


@pytest.mark.parametrize("msg", [{"status": "account_mismatch"}, {"status": "auth_required"},
                                  {"status": "timeout"}, {"status": "invalid_data"},
                                  {"status": "ok", "identity": "b"*64}, {"status": "internal-secret"}])
def test_failed_activation_never_replaces_extension(bound, monkeypatch, msg):
    home, folder, sink = bound
    monkeypatch.setattr(grants, "_read", lambda *_: msg)
    result = grants.check(home, activate=True)
    assert not result["published"] and result["status"] in collector.FAILURES
    assert not sink.exists() and not (folder / grants.MARKER).exists()


def test_no_marker_left_after_io_failure(bound, monkeypatch):
    home, folder, _ = bound
    monkeypatch.setattr(grants, "_read", lambda *_: empty())
    monkeypatch.setattr(collector, "_write", lambda *_: (_ for _ in ()).throw(OSError()))
    with pytest.raises(OSError):
        grants.check(home, activate=True)
    assert not (folder / grants.MARKER).exists()


def test_skip_live_profile(bound, monkeypatch):
    home, folder, _ = bound
    profile = folder.parent / "openai-profile"
    profile.mkdir(mode=0o700)
    (profile / "SingletonLock").symlink_to(f"host-{os.getpid()}")
    monkeypatch.setattr(grants, "_read", lambda *_: pytest.fail("live profile"))
    assert grants.check(home)["status"] == grants.login(home)["status"] == "profile_busy"


def response(data):
    return SimpleNamespace(url="https://api.openai.com/v1/dashboard/billing/credit_grants",
                           request=SimpleNamespace(method="GET"), status=200, json=lambda: data)


def test_grant_response_is_scoped_and_must_confirm_empty():
    data = dict(total_granted=0, total_used=0, total_available=0, grants={"data": []})
    r = response(data)
    assert grants._is_grants(r) and grants._confirmed_empty(r)
    r.url += ".bogus"
    assert not grants._is_grants(r)
    for bad in (dict(total_granted=1), dict(total_used=False), dict(grants={"data": [{}]}),
                dict(grants={}), dict(grants={"data": [], "has_more": True})):
        assert not grants._confirmed_empty(response({**data, **bad}))


@pytest.mark.parametrize("mode", ["ok", "missing", "switched", "conflicting", "login"])
def test_two_project_checks_and_network_receipt(monkeypatch, mode):
    expected = "a" * 64
    before = {"status": "ok", "identity": expected}
    after = {**before, "identity": "b" * 64} if mode == "switched" else before
    replies = iter([before, empty(), after])
    monkeypatch.setattr(grants, "_visit", lambda *_: next(replies))
    r = response(dict(total_granted=0, total_used=0, total_available=int(mode == "conflicting"), grants={"data": []}))
    if mode == "login":
        r.status = 401
    page = SimpleNamespace(on=lambda event, callback: callback(r) if mode != "missing" else None)
    result = grants._observe(page, expected)
    assert result["status"] == {"ok": "ok", "switched": "account_mismatch",
                                "login": "auth_required"}.get(mode, "invalid_data")


def test_sign_in_interstitial_is_not_a_verified_zero(monkeypatch):
    page = SimpleNamespace(url=grants.PROJECTS, goto=lambda *a, **k: SimpleNamespace(status=403),
                           evaluate=lambda *_: {"status": "invalid_data"}, wait_for_timeout=lambda *_: None)
    ticks = iter([0, 1, 22])
    monkeypatch.setattr(grants.time, "monotonic", lambda: next(ticks))
    assert grants._visit(page, grants.PROJECTS, "a" * 64) == {"status": "auth_required"}
