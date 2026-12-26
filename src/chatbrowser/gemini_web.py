"""Single-account, profile-isolated native host for the Gemini usage page."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from hashlib import sha256
from hmac import compare_digest
from pathlib import Path
import re
import sys

from . import collector, installer

HOST = "org.chatarch.chatbrowser.gemini_web"
ORIGIN = "chrome-extension://dokfhigggfhpdmdgglfhiipblafakdli/"
SOURCE = re.compile(r"google-ai-[a-z][a-z0-9-]{0,31}")
CLIENT = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
FAILURES = {"invalid_data", "auth_error", "account_mismatch", "network_error"}
PERIODS = {"5h": timedelta(hours=5), "weekly": timedelta(days=7)}


def _validate(binding):
    if (binding.keys() != {"id", "account_sha256"}
            or not SOURCE.fullmatch(binding["id"])
            or not collector.DIGEST.fullmatch(binding["account_sha256"])):
        raise ValueError("Invalid source")
    return binding


def bind(home: Path, source_id: str, digest: str):
    """Pin both sides before the first successful Chrome observation."""
    binding = _validate({"id": source_id, "account_sha256": digest})
    with collector.exclusive(home, gemini_web=True) as folder:
        path = folder / "binding.json"
        if path.exists():
            if collector.load(path) != binding:
                raise ValueError("A different binding already exists")
            return
        if (folder / "paired.json").exists():
            raise ValueError("Existing pair lacks its binding")
        collector.save(path, binding)


def _sink(home, source_id):
    path = home / "glance/private/google-ai" / (source_id + ".browser.json")
    installer._check_path(path)
    return path


def _stamp(now):
    return now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _usage(data, now):
    if not isinstance(data, dict) or data.keys() != PERIODS.keys():
        raise ValueError("Missing usage period")
    result = {"observed_at": _stamp(now)}
    for key, duration in PERIODS.items():
        row = data[key]
        if not isinstance(row, dict) or row.keys() != {"used_percent", "reset_at"}:
            raise ValueError("Invalid usage fields")
        used, reset = row["used_percent"], row["reset_at"]
        if type(used) not in (int, float) or not 0 <= used <= 100:
            raise ValueError("Invalid percentage")
        if reset is not None:
            if not isinstance(reset, str) or len(reset) != 20:
                raise ValueError("Invalid timestamp")
            instant = datetime.strptime(reset, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            if reset != _stamp(instant) or not now < instant <= now + duration + timedelta(minutes=2):
                raise ValueError("Reset outside window")
        result[key] = {"used_percent": used, "reset_at": reset}
    return result


def dispatch(home, msg, now=None):
    """No caller-supplied paths, account names, selectors, arbitrary records or page text."""
    if not isinstance(msg, dict) or not CLIENT.fullmatch(msg.get("client", "")):
        raise ValueError("Invalid client")
    client = sha256(msg["client"].encode()).hexdigest()
    now = now or datetime.now(timezone.utc)
    with collector.exclusive(home, gemini_web=True) as folder:
        binding = _validate(collector.load(folder / "binding.json"))
        pair = folder / "paired.json"
        paired = pair.exists()
        if paired and collector.load(pair) != {"client": client}:
            return {"ok": False, "error": "wrong_profile"}
        expected = binding["account_sha256"]
        if msg == {"op": "settings", "client": msg["client"]}:
            return {"ok": True, "expected": expected}
        status = msg.get("status")
        if msg.get("op") != "record" or status not in FAILURES | {"ok"}:
            raise ValueError("Invalid operation")
        fields = {"op", "client", "status"}
        usage = None
        if status == "ok":
            if msg.keys() != fields | {"identity", "usage"}:
                raise ValueError("Invalid record")
            if not collector.DIGEST.fullmatch(msg["identity"]) or not compare_digest(msg["identity"], expected):
                status = "account_mismatch"
            else:
                try:
                    usage = _usage(msg["usage"], now)
                except ValueError:
                    status = "invalid_data"
        elif msg.keys() != fields:
            raise ValueError("Unexpected failure fields")
        stamp = _stamp(now)
        receipt = {"status": status, "attempted_at": stamp, "last_success_at": stamp if usage else None}
        # A wrong first profile must never claim the receiver or erase another reading.
        if paired or usage:
            path = _sink(home, binding["id"])
            prior = collector.load(path)
            if path.exists() and any(prior.get(k) != v for k, v in binding.items()):
                raise ValueError("Refusing to overwrite another account")
            if not paired:
                collector.save(pair, {"client": client})
            collector.save(path, {"schema": 1, **binding, **receipt, "gemini_usage": usage})
        return {"ok": True, **receipt}


def status(home):
    root = home / "chatbrowser/gemini-web"
    installer._check_path(root)
    pair = collector.load(root / "paired.json")
    binding = collector.load(root / "binding.json")
    state = {"paired": bool(collector.DIGEST.fullmatch(pair.get("client", ""))),
             "bound": bool(binding), "status": "pending", "attempted_at": None, "last_success_at": None}
    if binding:
        source = _validate(binding)["id"]
        saved = collector.load(_sink(home, source))
        if saved:
            if any(saved.get(k) != v for k, v in binding.items()) or saved.get("status") not in FAILURES | {"ok"}:
                raise ValueError("Unexpected snapshot")
            state.update(status=saved["status"], attempted_at=installer._timestamp(saved.get("attempted_at")),
                         last_success_at=installer._timestamp(saved.get("last_success_at")))
    return state


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(1)
    sys.exit(collector.serve(installer.home(), sys.argv[1], sys.stdin.buffer, sys.stdout.buffer, gemini_web=True))
