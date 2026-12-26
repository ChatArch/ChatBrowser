from datetime import datetime, timedelta, timezone
from pathlib import Path
import subprocess
import sys

import pytest
from click.testing import CliRunner

pytest.importorskip("fcntl")
from chatbrowser import macos_wake as wake
from chatbrowser.cli import main

NOW = datetime(2026, 7, 20, 4, 0, tzinfo=timezone.utc)
PAST = (NOW - timedelta(hours=2)).isoformat()


@pytest.fixture()
def setup(tmp_path, monkeypatch):
    home = tmp_path.resolve()
    root = home / ".chatarch"
    monkeypatch.setenv("HOME",str(home))
    monkeypatch.setenv("CHATARCH_HOME",str(root))
    monkeypatch.setattr(sys,"platform","darwin")
    profiles = home / "Library/Application Support/Google/Chrome"
    (profiles/"Profile 2").mkdir(parents=True)
    (profiles/"Default").mkdir()
    calls = []
    monkeypatch.setattr(wake,"_running",lambda: True)
    monkeypatch.setattr(subprocess,"run",lambda args, **kw: calls.append((args,kw)))
    gem = {"paired":True,"bound":True,"status":"ok","attempted_at":PAST}
    credits = {"paired":True,"sources":[{**gem,"source":"gemini-api-free"}]}
    monkeypatch.setattr(wake,"_read",lambda ch, root: gem if ch=="gemini-web" else credits)
    return root,calls,gem,credits


def test_dry_run_and_launch_only_for_due_profiles(setup):
    root,calls,gem,credits = setup
    params=["collector","wake","--gemini-profile","Default","--credits-profile","Profile 2"]
    r=CliRunner().invoke(main,params)
    assert r.exit_code==0 and "would-request" in r.output and not root.exists() and not calls
    credits["paired"]=False
    r=CliRunner().invoke(main,[*params,"--apply","--output","json"])
    assert r.exit_code==0 and "requested" in r.output and "idle" in r.output
    assert len(calls)==1
    args,kwargs=calls[0]
    assert args==["/usr/bin/open","-g","-n","-a","/Applications/Google Chrome.app",
                  "--args","--no-startup-window","--profile-directory=Default"]
    assert kwargs["timeout"]==10 and kwargs["check"]
    assert (root/"chatbrowser/wake/gemini-web.json").stat().st_mode & 0o777==0o600
    assert not (root/"chatbrowser/wake/collector.json").exists()


def test_cooldown_resets_only_after_a_new_receipt(setup):
    root,calls,gem,_=setup
    (root/"chatbrowser").mkdir(parents=True)
    def action(sec):
        return wake._plan(root,"gemini-web","Default",NOW+timedelta(seconds=sec),True)["action"]
    assert [action(sec) for sec in (0,599,600,4199,4200)]==["requested","waiting","requested","waiting","requested"]
    assert len(calls)==3
    gem["attempted_at"]=(NOW+timedelta(seconds=4201)).isoformat()
    assert action(4202)=="idle" and action(6030)=="idle" and action(6031)=="requested"


@pytest.mark.parametrize("value",["", "../Profile 2","--remote-debugging-port=1","Profile 1/other","Guest Profile","https://example.com"])
def test_no_freeform_profile_or_arguments(value,setup):
    with pytest.raises(ValueError):
        wake.wake(gemini=value,apply=True)
    assert not setup[1]


def test_profile_and_store_guards(setup):
    root,calls,_,_=setup
    with pytest.raises(ValueError):
        wake.wake(credits="Default",gemini="Default",apply=True)
    assert wake.wake(gemini="Profile 999",apply=True)["collectors"][0]["action"]=="launch_failed"
    assert not calls
    path=root/"chatbrowser/wake/collector.json"
    path.symlink_to(root/"elsewhere")
    assert wake.wake(credits="Default",apply=True)["collectors"][0]["action"]=="invalid_state"
    assert not (root/"elsewhere").exists() and not calls


def test_failed_launch_is_not_a_collection_and_has_backoff(setup,monkeypatch):
    def fail(*args,**kwargs):
        raise subprocess.TimeoutExpired("open",10)
    monkeypatch.setattr(subprocess,"run",fail)
    assert wake.wake(gemini="Default",apply=True)["collectors"][0]["action"]=="launch_failed"
    assert wake.wake(gemini="Default",apply=True)["collectors"][0]["action"]=="waiting"
    assert not (setup[0]/"glance").exists()

def test_cold_start_preserves_chrome_profile_selection(setup, monkeypatch):
    _, calls, _, _ = setup
    running = iter([False, False, True])
    monkeypatch.setattr(wake, "_running", lambda: next(running))
    monkeypatch.setattr(wake.time, "sleep", lambda _: None)
    result = wake.wake(gemini="Default", apply=True)
    assert result["collectors"][0]["action"] == "requested"
    assert len(calls) == 2
    assert calls[0][0][-1] == "--no-startup-window"
    assert calls[1][0] == [*calls[0][0], "--profile-directory=Default"]


def test_unavailable_browser_does_not_forward_the_profile(setup, monkeypatch):
    _, calls, _, _ = setup
    monkeypatch.setattr(wake, "_running", lambda: False)
    monkeypatch.setattr(wake.time, "sleep", lambda _: None)
    assert wake.wake(gemini="Default", apply=True)["collectors"][0]["action"] == "launch_failed"
    assert len(calls) == 1
