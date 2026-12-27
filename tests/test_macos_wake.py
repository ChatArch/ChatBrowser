from datetime import datetime, timedelta, timezone
import json
import subprocess
import sys

import pytest
from click.testing import CliRunner

pytest.importorskip("fcntl")
from chatbrowser import macos_wake as wake
from chatbrowser.cli import main

NOW = datetime(2026, 7, 20, 4, 0, tzinfo=timezone.utc)
PAST = (NOW - timedelta(days=1)).isoformat()
AZURE = "azure-student-credit"
DOM = ("openai-api-credit", "gemini-api-free", "gemini-ultra-credit")


@pytest.fixture()
def setup(tmp_path, monkeypatch):
    home = tmp_path.resolve()
    root = home / ".chatarch"
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("CHATARCH_HOME", str(root))
    monkeypatch.setattr(sys, "platform", "darwin")
    profiles = home / "Library/Application Support/Google/Chrome"
    (profiles / "Profile 2").mkdir(parents=True)
    (profiles / "Default").mkdir()
    calls = []
    monkeypatch.setattr(wake, "_running", lambda: True)
    monkeypatch.setattr(subprocess, "run", lambda args, **kw: calls.append((args, kw)))

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.astimezone(tz)

    monkeypatch.setattr(wake, "datetime", Clock)
    azure = {"bound": True, "status": "ok", "attempted_at": PAST, "source": AZURE}
    credits = {"paired": True, "sources": [azure, *[dict(azure, source=name) for name in DOM]]}
    monkeypatch.setattr(wake.installer, "status", lambda: credits)
    return root, calls, azure, credits


def test_dry_run_and_launch_only_for_overdue_azure(setup):
    root, calls, _, _ = setup
    params = ["collector", "wake", "--gemini-profile", "Default", "--credits-profile", "Profile 2",
              "--output", "json"]
    runner = CliRunner()
    expected = [{"channel": "collector", "sources": [AZURE], "action": "would-request"},
                {"channel": "gemini-web", "sources": [], "action": "idle"}]
    result = runner.invoke(main, params)
    assert result.exit_code == 0 and json.loads(result.output)["collectors"] == expected
    assert not root.exists() and not calls
    result = runner.invoke(main, [*params, "--apply"])
    expected[0]["action"] = "requested"
    assert result.exit_code == 0 and json.loads(result.output)["collectors"] == expected
    assert len(calls) == 1
    args, kwargs = calls[0]
    assert args == ["/usr/bin/open", "-g", "-n", "-a", "/Applications/Google Chrome.app",
                    "--args", "--no-startup-window", "--profile-directory=Profile 2"]
    assert kwargs["timeout"] == 10 and kwargs["check"]
    request = root / "chatbrowser/wake/collector.json"
    assert request.stat().st_mode & 0o777 == 0o600
    assert json.loads(request.read_text())["receipts"] == {AZURE: PAST}
    assert not (root / "chatbrowser/wake/gemini-web.json").exists()
    assert not (root / "glance").exists()


def test_legacy_gemini_argument_is_idle_without_any_profile_or_host_access(setup, monkeypatch):
    root, calls, _, _ = setup
    monkeypatch.setattr(wake.installer, "status", lambda: pytest.fail("unused collector"))
    monkeypatch.setattr(wake, "_running", lambda: pytest.fail("unexpected Chrome probe"))
    result = CliRunner().invoke(main, ["collector", "wake", "--gemini-profile", "Profile 999",
                                       "--apply", "--output", "json"])
    assert result.exit_code == 0
    assert json.loads(result.output)["collectors"] == [{"channel": "gemini-web", "sources": [], "action": "idle"}]
    assert not calls and not root.exists()


@pytest.mark.parametrize("reason", ["fresh", "unbound", "unpaired", "missing"])
def test_dom_only_overdue_never_wakes_even_for_missing_or_failed_receipts(setup, monkeypatch, reason):
    root, calls, azure, credits = setup
    if reason == "fresh":
        azure["attempted_at"] = NOW.isoformat()
    elif reason == "missing":
        credits["sources"].remove(azure)
    elif reason == "unbound":
        azure["bound"] = False
    else:
        credits["paired"] = False
    for row in credits["sources"]:
        if row["source"] == "gemini-api-free":
            row.update(status="pending", attempted_at=None)
        if row["source"] == "gemini-ultra-credit":
            row.update(status="invalid_data", attempted_at=(NOW - timedelta(hours=2)).isoformat())
    monkeypatch.setattr(wake, "_running", lambda: pytest.fail("unexpected Chrome probe"))
    for apply in (False, True):
        output = wake.wake(credits="Profile 2", gemini="Default", apply=apply)
        assert all(r["action"] == "idle" and r["sources"] == [] for r in output["collectors"])
    assert not calls and not (root / "chatbrowser/wake/collector.json").exists()


def test_no_new_azure_receipt_is_not_a_resolution(setup):
    root, calls, azure, credits = setup
    path = root / "chatbrowser/wake/collector.json"
    assert wake.wake(credits="Profile 2", apply=True)["collectors"][0]["action"] == "requested"
    before = path.read_bytes()
    azure["bound"] = False
    credits["sources"][1]["attempted_at"] = NOW.isoformat()
    assert wake.wake(credits="Profile 2", apply=True)["collectors"][0]["action"] == "idle"
    assert path.read_bytes() == before and len(calls) == 1
    azure["bound"] = True
    assert wake.wake(credits="Profile 2", apply=True)["collectors"][0]["action"] == "waiting"
    assert path.read_bytes() == before and len(calls) == 1


def test_dom_only_reservation_does_not_delay_the_first_azure_request(setup):
    root, calls, azure, _ = setup
    path = root / "chatbrowser/wake/collector.json"
    path.parent.mkdir(parents=True)
    old = {"pending": True, "requested_at": int(NOW.timestamp()), "profile": "Profile 2",
           "attempts": 2, "receipts": {source: PAST for source in DOM}}
    path.write_text(json.dumps(old))
    azure.update(status="pending", attempted_at=None)
    assert wake.wake(credits="Profile 2", apply=True)["collectors"][0]["action"] == "requested"
    saved = json.loads(path.read_text())
    assert saved["receipts"] == {AZURE: None} and saved["attempts"] == 1 and len(calls) == 1


def test_cooldown_ignores_old_mixed_requests_and_dom_receipt_changes(setup):
    root, calls, azure, credits = setup
    path = root / "chatbrowser/wake/collector.json"
    path.parent.mkdir(parents=True)

    def action(sec):
        return wake._plan(root, "collector", "Profile 2", NOW + timedelta(seconds=sec), True)["action"]

    assert action(0) == "requested"
    # A launch reservation from before the direct-read filter could contain all providers.
    old = json.loads(path.read_text())
    old["receipts"].update({source: PAST for source in DOM})
    path.write_text(json.dumps(old))
    credits["sources"][1]["attempted_at"] = NOW.isoformat()
    assert [action(sec) for sec in (599, 600, 4199, 4200)] == ["waiting", "requested", "waiting", "requested"]
    assert len(calls) == 3
    azure["attempted_at"] = (NOW + timedelta(seconds=4201)).isoformat()
    assert action(4202) == "idle"
    assert not json.loads(path.read_text())["pending"]
    assert action(21 * 3600 + 29) == "idle"
    assert action(21 * 3600 + 30) == "requested"


@pytest.mark.parametrize("value", ["", "../Profile 2", "--remote-debugging-port=1", "Profile 1/other",
                                  "Guest Profile", "https://example.com"])
def test_no_freeform_profile_or_arguments(value, setup):
    with pytest.raises(ValueError):
        wake.wake(gemini=value, apply=True)
    assert not setup[1]


def test_profile_and_store_guards(setup):
    root, calls, _, _ = setup
    with pytest.raises(ValueError):
        wake.wake(credits="Default", gemini="Default", apply=True)
    assert wake.wake(credits="Profile 999", apply=True)["collectors"][0]["action"] == "launch_failed"
    assert not calls
    path = root / "chatbrowser/wake/collector.json"
    path.rename(root / "old-request")
    path.symlink_to(root / "elsewhere")
    assert wake.wake(credits="Default", apply=True)["collectors"][0]["action"] == "invalid_state"
    assert not (root / "elsewhere").exists() and not calls


def test_failed_launch_is_not_a_collection_and_has_backoff(setup, monkeypatch):
    def fail(*args, **kwargs):
        raise subprocess.TimeoutExpired("open", 10)
    monkeypatch.setattr(subprocess, "run", fail)
    assert wake.wake(credits="Default", apply=True)["collectors"][0]["action"] == "launch_failed"
    assert wake.wake(credits="Default", apply=True)["collectors"][0]["action"] == "waiting"
    assert not (setup[0] / "glance").exists()


def test_cold_start_preserves_chrome_profile_selection(setup, monkeypatch):
    _, calls, _, _ = setup
    running = iter([False, False, True])
    monkeypatch.setattr(wake, "_running", lambda: next(running))
    monkeypatch.setattr(wake.time, "sleep", lambda _: None)
    result = wake.wake(credits="Default", apply=True)
    assert result["collectors"][0]["action"] == "requested"
    assert len(calls) == 2
    assert calls[0][0][-1] == "--no-startup-window"
    assert calls[1][0] == [*calls[0][0], "--profile-directory=Default"]


def test_unavailable_browser_does_not_forward_the_profile(setup, monkeypatch):
    _, calls, _, _ = setup
    monkeypatch.setattr(wake, "_running", lambda: False)
    monkeypatch.setattr(wake.time, "sleep", lambda _: None)
    assert wake.wake(credits="Default", apply=True)["collectors"][0]["action"] == "launch_failed"
    assert len(calls) == 1
