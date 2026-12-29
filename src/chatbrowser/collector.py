"""Native Messaging host for the local subscription collector.

Only pre-bound sources can publish. The client cannot choose a destination,
return a URL, invoke commands, or hand arbitrary text to a Glance renderer.
"""
from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
from contextlib import contextmanager
from datetime import date, datetime, timezone, timedelta
from decimal import Decimal
from pathlib import Path
import re
import stat
import struct
import sys
import tempfile

HOST = "org.chatarch.chatbrowser.credits"
ORIGIN = "chrome-extension://kniblikmmdgepnjjgmgpicejmbajbgoh/"
GEMINI = "gemini-api-free"
ULTRA = "gemini-ultra-credit"
OPENAI = "openai-api-credit"
SINKS = {"azure-student-credit": "students", OPENAI: "pro", GEMINI: "free", ULTRA: "ultra"}
GOOGLE_FIELDS = {GEMINI: "quota", ULTRA: "grant"}
MODEL_NAME = re.compile(
    r"(?:Gemini|Gemma|Lyria|Antigravity|Genie|Nano Banana|Deep Research|Computer Use)(?: [A-Za-z0-9 .()/+-]+)?"
)
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{24,}|\d{9,}|\bprojects?(?:id)?\b", re.I)
FAILURES = {"auth_required", "account_mismatch", "invalid_data", "network_error", "timeout", "browser_error"}
GEMINI_FAILURES = FAILURES | {"not_free", "availability_redirect"}
MONEY = re.compile(r"(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,2})?")
DIGEST = re.compile("[a-f0-9]{64}")
LOCAL = timezone(timedelta(hours=8))


def _directory(path: Path):
    if path.is_symlink():
        raise ValueError("unsafe directory")
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not path.is_dir() or path.stat().st_uid != os.getuid():
        raise ValueError("unsafe owner")


def atomic(path: Path, content: bytes, mode=0o600):
    _directory(path.parent)
    if path.is_symlink():
        raise ValueError("unsafe file")
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        try:
            os.fchmod(handle.fileno(), mode)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
            os.replace(handle.name, path)
        finally:
            Path(handle.name).unlink(missing_ok=True)


def save(path, value):
    atomic(path, (json.dumps(value, separators=(",", ":"), allow_nan=False) + "\n").encode())


def load(path):
    if path.is_symlink():
        raise ValueError("unsafe path")
    if not path.exists():
        return {}
    if not path.is_file() or path.stat().st_size > 65536:
        raise ValueError("invalid file")
    obj = json.loads(path.read_bytes())
    if not isinstance(obj, dict):
        raise ValueError("expected object")
    return obj


@contextmanager
def exclusive(home: Path, *, gemini_web=False):
    _directory(home / "chatbrowser")
    folder = home / "chatbrowser" / ("gemini-web" if gemini_web else "collector")
    _directory(folder)
    fd = os.open(folder / "lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield folder


def binding(kind: str, identifier: str):
    if kind == "azure-student-credit":
        identifier = identifier.lower()
        pattern = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
    elif kind == OPENAI:
        pattern = r"proj_[A-Za-z0-9_-]{8,96}"
    elif kind == GEMINI:
        pattern = r"[a-z][a-z0-9-]{4,28}[a-z0-9]"
    elif kind == ULTRA and DIGEST.fullmatch(identifier):
        # Only a precomputed SHA-256 digest may cross the account boundary.
        return identifier
    else:
        raise ValueError("unsupported source")
    if not re.fullmatch(pattern, identifier):
        raise ValueError("invalid identity")
    return hashlib.sha256(identifier.encode()).hexdigest()


def bind(home, kind, identifier):
    digest = binding(kind, identifier)
    with exclusive(home) as folder:
        path = folder / "bindings.json"
        records = load(path)
        if records.get(kind, digest) != digest:
            raise ValueError("existing identity differs")
        records[kind] = digest
        save(path, records)


def isolated_active(folder: Path, expected: str) -> bool:
    """Check the isolated writer marker under exclusive(). Only absence means disabled."""
    if not isinstance(expected, str) or not DIGEST.fullmatch(expected):
        raise ValueError("invalid project binding")
    path = folder / "openai-isolated.json"
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return False
    except OSError:
        raise ValueError("unreadable isolated collector state") from None
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077
                or info.st_nlink != 1 or info.st_size > 1024):
            raise ValueError("unsafe isolated collector state")
        # Preserve duplicate keys while checking the exact one-field object.
        pairs = json.loads(os.read(fd, 1025), object_pairs_hook=list)
    finally:
        os.close(fd)
    if pairs != [("expected", expected)]:
        raise ValueError("invalid isolated collector state")
    return True


def _extension_allowed(folder, kind, expected):
    if kind != OPENAI:
        return True
    try:
        return not isolated_active(folder, expected)
    except (OSError, ValueError, RecursionError):
        # Hold only this source until local state is repaired.
        return False


def _balance(row, today, kind):
    if (kind == OPENAI and isinstance(row, dict)
            and row.keys() == {"observed_on", "no_grants"} and row["no_grants"] is True
            and isinstance(row["observed_on"], str)):
        observed = date.fromisoformat(row["observed_on"])
        if observed > today or row["observed_on"] != observed.isoformat():
            raise ValueError("invalid observation date")
        return row
    fields = {"observed_on", "expires_on", "total_usd", "remaining_usd"}
    if not isinstance(row, dict) or row.keys() != fields or not all(isinstance(v, str) for v in row.values()):
        raise ValueError("invalid fields")
    if not all(MONEY.fullmatch(row[k]) for k in ("total_usd", "remaining_usd")):
        raise ValueError("invalid amount")
    total = Decimal(row["total_usd"])
    if total <= 0 or Decimal(row["remaining_usd"]) > total:
        raise ValueError("invalid balance")
    observed, expires = (date.fromisoformat(row[k]) for k in ("observed_on", "expires_on"))
    if (observed > today or observed > expires or row["observed_on"] != observed.isoformat()
            or row["expires_on"] != expires.isoformat()):
        raise ValueError("invalid dates")
    return row


def _quota(row):
    if (not isinstance(row, dict) or row.keys() != {"tier", "window_days", "models"}
            or row["tier"] != "free" or type(row["window_days"]) is not int or row["window_days"] != 1
            or not isinstance(row["models"], list) or not 1 <= len(row["models"]) <= 100):
        raise ValueError("invalid quota")
    seen = set()
    for model in row["models"]:
        if not isinstance(model, dict) or model.keys() != {"name", "rpm", "tpm", "rpd"}:
            raise ValueError("invalid model")
        name = model["name"]
        if (not isinstance(name, str) or len(name) > 80 or not MODEL_NAME.fullmatch(name)
                or " ".join(name.split()) != name or IDENTIFIER.search(name) or name.lower() in seen):
            raise ValueError("invalid model name")
        seen.add(name.lower())
        available = False
        for metric in ("rpm", "tpm", "rpd"):
            pair = model[metric]
            if pair is None:
                continue
            if (not isinstance(pair, list) or len(pair) != 2 or pair[0] is None
                    or any(type(n) is not int or not 0 <= n <= 10**12 for n in pair if n is not None)):
                raise ValueError("invalid usage or limit")
            available |= pair[1] is None or pair[1] > 0
        if not available:
            raise ValueError("no free limits")
    return row


def _grant(row):
    # A monthly entitlement never establishes a spendable balance.
    fields = {"month", "monthly_usd", "expires_on", "applied", "billing_available"}
    if (not isinstance(row, dict) or row.keys() != fields
            or not isinstance(row["month"], str) or not re.fullmatch(r"20[0-9]{2}-(?:0[1-9]|1[0-2])", row["month"])
            or type(row["monthly_usd"]) is not int or row["monthly_usd"] != 40
            or type(row["applied"]) is not bool or type(row["billing_available"]) is not bool
            or (row["applied"] and not row["billing_available"])
            or not isinstance(row["expires_on"], str)):
        raise ValueError("invalid grant")
    expiry = date.fromisoformat(row["expires_on"])
    if expiry.isoformat() != row["expires_on"] or row["expires_on"][:7] < row["month"]:
        raise ValueError("invalid expiration")
    return row


def _current_grant(grant, today):
    return grant["month"] == today.isoformat()[:7] and grant["expires_on"] >= today.isoformat()


def _write(home, kind, expected, msg, now):
    folder = home / "glance/private" / kind
    for root in (home/"glance", home/"glance/private", folder):
        _directory(root)
    path = folder / (SINKS[kind] + ".browser.json")
    prior = load(path)
    stamp = now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    last = prior.get("last_success_at")
    if last is not None:
        if not isinstance(last, str):
            raise ValueError("invalid timestamp")
        last = datetime.fromisoformat(last.replace("Z", "+00:00")).astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    status = msg["status"]
    if status == "ok":
        if not isinstance(msg.get("identity"), str) or not DIGEST.fullmatch(msg["identity"]) or not hmac.compare_digest(expected, msg["identity"]):
            status = "account_mismatch"
    elif status not in (GEMINI_FAILURES if kind == GEMINI else FAILURES):
        raise ValueError("invalid status")
    today = now.astimezone(LOCAL).date()
    if kind in GOOGLE_FIELDS:
        field = GOOGLE_FIELDS[kind]
        validate = _grant if kind == ULTRA else _quota
        observation = prior.get(field)
        if prior and (prior.keys() != {"schema", "status", "attempted_at", "last_success_at", field}
                      or prior["schema"] != 1 or (observation is None) != (last is None)):
            raise ValueError("invalid prior observation")
        if observation is not None:
            validate(observation)
            if kind == ULTRA and not _current_grant(observation, today):
                observation = last = None
        if status == "ok":
            try:
                observation = validate(msg.get(field))
                if kind == ULTRA and not _current_grant(observation, today):
                    raise ValueError("stale grant")
                last = stamp
            except ValueError:
                status = "invalid_data"
        # A later transport error must not resurrect an ineligible observation.
        if status in {"not_free", "account_mismatch"} or (kind == ULTRA and status == "invalid_data"):
            observation = last = None
        data = {field: observation}
    else:
        history = [_balance(item, today, kind) for item in prior.get("history", [])]
        if prior and (prior.get("schema") != 1 or prior.get("balance") != (history[-1] if history else None)):
            raise ValueError("invalid prior balance")
        if status == "ok":
            try:
                row = _balance(msg.get("balance"), today, kind)
                if history and row["observed_on"] < history[-1]["observed_on"]:
                    raise ValueError("stale page")
                if row.get("no_grants"):
                    if row["observed_on"] != today.isoformat():
                        raise ValueError("stale empty grant list")
                elif kind == OPENAI and Decimal(row["total_usd"]) not in {100, 200}:
                    raise ValueError("ambiguous grant")
            except ValueError:
                status = "invalid_data"
            else:
                if history and row["observed_on"] == history[-1]["observed_on"]:
                    history.pop()
                history.append(row)
                last = stamp
        data = {"balance": history[-1] if history else None, "history": history[-90:]}
    save(path, {"schema": 1, "status": status, "attempted_at": stamp, "last_success_at": last, **data})
    return {"ok": True, "status": status, "attempted_at": stamp, "last_success_at": last}


def dispatch(home: Path, msg, now=None):
    if (not isinstance(msg, dict) or not isinstance(msg.get("client"), str)
            or not re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", msg["client"])):
        raise ValueError("invalid client")
    with exclusive(home) as folder:
        enabled = load(folder / "bindings.json")
        if not enabled or any(k not in SINKS or not DIGEST.fullmatch(v) for k,v in enabled.items()):
            raise ValueError("missing bindings")
        client = hashlib.sha256(msg["client"].encode()).hexdigest()
        pairing = folder / "paired.json"
        previous = load(pairing)
        if not previous:
            if msg.get("op") != "settings" or msg.keys() != {"op", "client"}:
                raise ValueError("not paired")
            save(pairing, {"client": client})
        elif previous.get("client") != client:
            return {"ok": False, "error": "wrong_profile"}
        if msg.get("op") == "settings" and msg.keys() == {"op", "client"}:
            sources = [
                {"id": k, "expected": v} if k == OPENAI or k in GOOGLE_FIELDS else {"id": k}
                for k, v in enabled.items() if _extension_allowed(folder, k, v)
            ]
            return {"ok": True, "sources": sources}
        field = GOOGLE_FIELDS.get(msg.get("id"), "balance")
        if (msg.get("op") != "record" or msg.get("id") not in enabled
                or msg.keys() - {"op", "client", "id", "status", "identity", field}):
            raise ValueError("bad message")
        kind = msg["id"]
        # A tab may still be collecting with settings obtained before activation.
        if not _extension_allowed(folder, kind, enabled[kind]):
            return {"ok": False, "error": "source_unavailable"}
        return _write(home, kind, enabled[kind], msg, now or datetime.now(timezone.utc))


def serve(home, origin, reader, writer, *, gemini_web=False):
    identity, handler = ORIGIN, dispatch
    if gemini_web:
        from . import gemini_web as usage
        identity, handler = usage.ORIGIN, usage.dispatch
    if origin != identity:
        return 1
    try:
        size, = struct.unpack("=I", reader.read(4))
        if not 0 < size <= 32768:
            raise ValueError("invalid length")
        body = reader.read(size)
        if len(body) != size:
            raise ValueError("truncated")
        msg = json.loads(body)
        if size > 4096 and not (not gemini_web and isinstance(msg, dict) and msg.get("op") == "record" and msg.get("id") == GEMINI):
            raise ValueError("invalid length")
        response = handler(home, msg)
    except (KeyError, ValueError, TypeError, RecursionError, OSError, OverflowError, struct.error):
        response = {"ok": False, "error": "host_error"}
    payload = json.dumps(response).encode()
    writer.write(struct.pack("=I", len(payload)) + payload)
    writer.flush()
    return 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(1)
    sys.exit(serve(Path(os.getenv("CHATARCH_HOME", Path.home()/".chatarch")), sys.argv[1],
                   sys.stdin.buffer, sys.stdout.buffer))
