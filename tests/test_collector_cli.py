"""No real home, browser, account or native registration is touched."""
import json
from pathlib import Path
import shlex
import sys
from types import SimpleNamespace

import pytest
from click.testing import CliRunner

from chatbrowser.cli import main

pytestmark = pytest.mark.skipif(sys.platform not in ("darwin", "linux"), reason="Chrome native host platforms")


@pytest.fixture
def sandbox(tmp_path, monkeypatch):
    base = tmp_path.resolve()
    monkeypatch.setenv("HOME", str(base))
    root = base / "ChatArch user's home"
    monkeypatch.setenv("CHATARCH_HOME", str(root))
    return root


def run(*args, data=None):
    return CliRunner().invoke(main, ["collector", *args], input=data)


@pytest.mark.parametrize(("action", "args", "status", "code"), [
    ("login", [], "login_opened", 0),
    ("disable", [], "ok", 0),
    ("check", [], "auth_required", 1),
    ("check", ["--activate"], "account_mismatch", 1),
    ("check", ["--activate"], "ok", 0),
])
def test_openai_commands_use_dedicated_profile_and_json(sandbox, monkeypatch, action, args, status, code):
    calls = []

    def invoke(home, **kwargs):
        calls.append((home, kwargs))
        return {"status": status}

    monkeypatch.setattr("chatbrowser.openai_profile", SimpleNamespace(**{action: invoke}), raising=False)
    result = run("openai", action, *args)
    assert result.exit_code == code, result.output
    assert json.loads(result.output) == {"status": status}
    assert calls == [(sandbox, {"activate": bool(args)} if action == "check" else {})]


@pytest.mark.parametrize("action", ["login", "disable", "check"])
def test_openai_profile_errors_do_not_disclose_exception_text(sandbox, monkeypatch, action):
    def fail(home, **kwargs):
        raise ValueError("PRIVATE_CANARY")

    monkeypatch.setattr("chatbrowser.openai_profile", SimpleNamespace(**{action: fail}), raising=False)
    result = run("openai", action)
    assert result.exit_code == 1
    assert json.loads(result.output) == {"status": "invalid_state"}
    assert "PRIVATE_CANARY" not in result.output


@pytest.mark.parametrize(("platform", "relative"), [
    ("darwin", "Library/Application Support/Google/Chrome"),
    ("linux", ".config/google-chrome"),
])
def test_preview_then_install(sandbox, monkeypatch, platform, relative):
    from chatbrowser import collector
    monkeypatch.setattr(sys, "platform", platform)
    preview = run("install")
    assert preview.exit_code == 0 and "dry-run" in preview.output
    assert not list(sandbox.parent.iterdir())
    folder = sandbox / "chatbrowser/collector"
    manifest = sandbox.parent / relative / "NativeMessagingHosts" / (collector.HOST + ".json")
    for _ in range(2):
        result = run("install", "--apply")
        assert result.exit_code == 0, result.output
        host = json.loads(manifest.read_text())
        assert host["name"] == collector.HOST and host["type"] == "stdio"
        assert host["allowed_origins"] == [collector.ORIGIN]
        launcher = Path(host["path"])
        assert launcher == folder / "native-host"
        assert launcher.stat().st_mode & 0o777 == 0o700
        assert launcher.read_text() == (
            f"#!/bin/sh\nexport CHATARCH_HOME={shlex.quote(str(sandbox))}\n"
            f'exec {shlex.quote(sys.executable)} -I -m chatbrowser.collector "$@"\n'
        )
        for path in Path(collector.__file__).with_name("extension").iterdir():
            if path.suffix in {".css", ".json", ".html", ".js"}:
                assert (folder / "extension" / path.name).read_bytes() == path.read_bytes()


@pytest.mark.parametrize("kind", ["host", "launcher", "asset", "directory-link", "file-link"])
def test_install_rejects_existing_unmanaged_targets(sandbox, kind):
    from chatbrowser import installer
    folder = sandbox / "chatbrowser/collector"
    path = {"host": installer._manifest_path(), "launcher": folder / "native-host",
            "asset": folder / "extension/manifest.json", "directory-link": folder / "extension",
            "file-link": folder / "install.json"}[kind]
    path.parent.mkdir(parents=True)
    if kind.endswith("-link"):
        path.symlink_to(sandbox.parent / "elsewhere")
    else:
        path.write_text("unmanaged")
    assert run("install", "--apply").exit_code != 0
    assert not (sandbox.parent / "elsewhere").exists()
    assert path.is_symlink() or path.read_text() == "unmanaged"
    if kind != "launcher":
        assert not (folder / "native-host").exists()


def test_unexpected_edits_are_not_overwritten(sandbox):
    assert run("install", "--apply").exit_code == 0
    launcher = sandbox / "chatbrowser/collector/native-host"
    launcher.write_text("changed")
    assert run("install", "--apply").exit_code != 0
    assert launcher.read_text() == "changed"


@pytest.mark.parametrize(("kind", "identifier"), [
    ("azure-student-credit", "01234567-89ab-cdef-0123-456789abcdef"),
    ("openai-api-credit", "proj_TestOnly00000"),
    ("gemini-api-free", "unit-test-free-1234"),
    ("gemini-ultra-credit", "a1" * 32),
])
def test_private_binding_and_status(sandbox, kind, identifier):
    from chatbrowser import collector
    args = ("bind", kind)
    assert run(*args, data=identifier).exit_code != 0 and not sandbox.exists()
    for bad_args in ((*args, "--apply", identifier), ("bind", identifier, "--apply")):
        rejected = run(*bad_args)
        assert rejected.exit_code != 0 and identifier not in rejected.output
    for value in (identifier + "\ninvalid", "X" * 200, "invalid!"):
        result = run(*args, "--apply", data=value)
        assert result.exit_code != 0 and value not in result.output
    result = run(*args, "--apply", data=identifier + "\n")
    assert result.exit_code == 0 and identifier not in result.output
    digest = collector.binding(kind, identifier)
    folder = sandbox / "chatbrowser/collector"
    assert json.loads((folder / "bindings.json").read_text()) == {kind: digest}
    collector.save(folder / "paired.json", {"client": digest})
    snapshot = sandbox / "glance/private" / kind / (collector.SINKS[kind] + ".browser.json")
    collector.save(snapshot, dict(status="auth_required", attempted_at="2026-01-01T00:00:00Z",
                                  last_success_at=identifier, history=[identifier], balance=identifier))
    for mode in ("json", "text"):
        report = run("status", "--output", mode)
        assert report.exit_code == 0 and "auth_required" in report.output
        assert identifier not in report.output and digest not in report.output
        if mode == "json":
            state = json.loads(report.output)
            assert state["paired"] is True
            entry, = [row for row in state["sources"] if row["bound"]]
            assert entry["source"] == kind and entry["attempted_at"] == "2026-01-01T00:00:00Z"
            assert entry["last_success_at"] is None
    collector.save(snapshot, {"status": identifier})
    assert identifier not in run("status").output


def test_status_and_unsupported_install_never_write(sandbox, monkeypatch):
    assert json.loads(run("status", "--output", "json").output)["paired"] is False
    monkeypatch.setattr(sys, "platform", "win32")
    assert run("install", "--apply").exit_code != 0
    assert not sandbox.exists()
