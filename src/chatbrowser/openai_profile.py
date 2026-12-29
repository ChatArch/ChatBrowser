"""Project-bound grants in a standalone Chrome profile.

Only login() opens a window. Chrome handles the platform's own session renewal.
No cookies, storage state, headers or browser response bodies are exported.
"""
from __future__ import annotations

import fcntl
import os
import shutil
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from importlib.resources import files
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlsplit

from . import collector

KIND = "openai-api-credit"
MARKER = "openai-isolated.json"
PLATFORM = "https://platform.openai.com"
PROJECTS = PLATFORM + "/settings/organization/projects"
GRANTS = PLATFORM + "/settings/organization/billing/credit-grants"


def _binding(folder):
    expected = collector.load(folder / "bindings.json").get(KIND)
    if not isinstance(expected, str) or not collector.DIGEST.fullmatch(expected):
        raise ValueError("missing binding")
    return expected


def _chrome():
    if sys.platform == "darwin":
        binary = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    else:
        binary = shutil.which("google-chrome")
    if not binary or not os.access(binary, os.X_OK):
        raise ValueError("Chrome unavailable")
    return binary


@contextmanager
def _profile(home):
    # This lock must never block the other native messaging sources during navigation.
    with collector.exclusive(home) as folder:
        expected = _binding(folder)
        path = folder.parent / "openai-profile"
        collector._directory(path)
        if path.stat().st_mode & 0o077:
            raise ValueError("unsafe profile")
        fd = os.open(path / ".reader.lock", os.O_RDWR | os.O_NOFOLLOW | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield path, expected
    finally:
        os.close(fd)


def _busy(path):
    # Chrome's process lock is typically a dangling symlink to hostname-pid.
    # Never unlink it or try to take over another instance.
    lock = path / "SingletonLock"
    if not lock.is_symlink():
        return lock.exists()
    target = os.readlink(lock)
    pid = target.rsplit("-", 1)[-1]
    if not pid.isdigit() or len(pid) > 9 or int(pid) < 1:
        return True
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def login(home: Path):
    """Start a real interactive sign-in with no automation or debugging port."""
    with _profile(home) as (path, _):
        if _busy(path):
            return {"status": "profile_busy"}
        subprocess.Popen(
            [_chrome(), f"--user-data-dir={path}", "--no-first-run", "--no-default-browser-check",
             "--disable-sync", "--disable-background-mode", "--app=" + PROJECTS],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    return {"status": "login_opened", "active_changed": False}


def _is_grants(response):
    url = urlsplit(response.url)
    return (url.scheme == "https" and url.netloc in {"api.openai.com", "platform.openai.com"}
            and url.path == "/v1/dashboard/billing/credit_grants" and response.request.method == "GET")


def _confirmed_empty(response):
    """Require the same empty result from the USD screen and its successful GET."""
    if response.status != 200:
        return False
    obj = response.json()
    if not isinstance(obj, dict) or not isinstance(obj.get("grants"), dict):
        return False
    return (obj["grants"].get("data") == [] and not obj["grants"].get("has_more")
            and all(type(obj.get(key)) in (int, float) and obj[key] == 0
                    for key in ("total_granted", "total_used", "total_available")))


def _visit(page, url, expected):
    # Reuse the packaged provider's two self-contained DOM readers. Never pass
    # authority or a binding to an unrelated redirect destination.
    source = files("chatbrowser").joinpath("extension", "openai.js").read_text(encoding="utf-8")
    body = source.split("export const openai = ", 1)[1].rstrip().removesuffix(";")
    method = "verify" if url == PROJECTS else "read"
    fn = "expected => (" + body + ")." + method + "(expected)"
    document = page.goto(url, wait_until="domcontentloaded", timeout=25000)
    deadline = time.monotonic() + 20
    last = "auth_required" if document and document.status in (401, 403) else "timeout"
    while time.monotonic() < deadline:
        target = urlsplit(page.url)
        if target.hostname == "auth.openai.com" or target.path.startswith(("/login", "/auth/", "/signup")):
            return {"status": "auth_required"}
        if target.scheme != "https" or target.netloc != "platform.openai.com":
            return {"status": "invalid_data"}
        if target.path.rstrip("/") == urlsplit(url).path:
            try:
                result = page.evaluate(fn, expected if method == "verify" else None)
            except Exception as exc:
                # A sign-in redirect can replace the document between the origin check and the read.
                if "Execution context was destroyed" not in str(exc):
                    raise
                page.wait_for_timeout(500)
                continue
            status = result.get("status") if isinstance(result, dict) else None
            if status in ("auth_required", "account_mismatch", "ok"):
                return result
            if status == "invalid_data" and last != "auth_required":
                last = status
        page.wait_for_timeout(500)
    return {"status": last}


def _observe(page, expected):
    before = _visit(page, PROJECTS, expected)
    if before.get("status") != "ok" or before.get("identity") != expected:
        return {"status": before["status"] if before.get("status") != "ok" else "account_mismatch"}
    replies = []
    page.on("response", lambda r: replies.append(r) if _is_grants(r) else None)
    result = _visit(page, GRANTS, expected)
    if result["status"] != "ok":
        return result
    balance = result.get("balance")
    if not isinstance(balance, dict):
        return {"status": "invalid_data"}
    if not replies:
        return {"status": "invalid_data"}
    if replies[-1].status != 200:
        return {"status": "auth_required" if replies[-1].status in (401, 403) else "network_error"}
    if balance.get("no_grants"):
        if not _confirmed_empty(replies[-1]):
            return {"status": "invalid_data"}
    else:
        obj = replies[-1].json()
        grants = obj.get("grants") if isinstance(obj, dict) else None
        rows = grants.get("data") if isinstance(grants, dict) else None
        if not isinstance(rows, list) or not rows or not all(isinstance(g, dict) for g in rows):
            return {"status": "invalid_data"}
    after = _visit(page, PROJECTS, expected)
    if after.get("status") != "ok":
        return {"status": after["status"]}
    if after.get("identity") != expected:
        return {"status": "account_mismatch"}
    return {"status": "ok", "identity": expected, "balance": balance}


def _read(path, expected):
    from playwright.sync_api import Error, TimeoutError, sync_playwright

    try:
        with sync_playwright() as driver:
            context = driver.chromium.launch_persistent_context(
                str(path), executable_path=_chrome(), headless=True, timeout=18000,
                accept_downloads=False, args=["--disable-sync", "--disable-background-mode"],
                ignore_default_args=["--use-mock-keychain", "--password-store=basic"],
            )
            try:
                return _observe(context.new_page(), expected)
            finally:
                context.close()
    except TimeoutError:
        return {"status": "timeout"}
    except Error as exc:
        return {"status": "network_error" if "net::ERR_" in str(exc) else "browser_error"}
    except (ValueError, TypeError, KeyError):
        return {"status": "invalid_data"}


def check(home: Path, *, activate=False):
    """A first failed verification must not displace or modify the paired source."""
    with _profile(home) as (path, expected):
        with collector.exclusive(home) as folder:
            active = collector.isolated_active(folder, expected)
        if _busy(path):
            return {"status": "profile_busy", "active": active, "published": False}
        message = _read(path, expected)
        now = datetime.now(timezone.utc)
        status = message.get("status")
        if status == "ok":
            try:
                if message.get("identity") != expected:
                    raise ValueError("identity mismatch")
                row = collector._balance(message["balance"], now.astimezone(collector.LOCAL).date(), KIND)
                if row.get("no_grants"):
                    if row["observed_on"] != now.astimezone(collector.LOCAL).date().isoformat():
                        raise ValueError("stale empty result")
                elif Decimal(row["total_usd"]) not in {100, 200}:
                    raise ValueError("ambiguous grant")
            except (ValueError, TypeError, KeyError):
                status = "invalid_data"
        elif status not in collector.FAILURES:
            status = "invalid_data"
        if status != "ok":
            message = {"status": status}
        with collector.exclusive(home) as folder:
            if _binding(folder) != expected or collector.isolated_active(folder, expected) != active:
                raise ValueError("writer changed")
            result = {"status": status, "active": active, "published": False}
            if active or (activate and status == "ok"):
                if not active:
                    collector.save(folder / MARKER, {"expected": expected})
                try:
                    receipt = collector._write(home, KIND, expected, message, now)
                except BaseException:
                    if not active:
                        (folder / MARKER).unlink()
                    raise
                if not active and receipt["status"] != "ok":
                    (folder / MARKER).unlink()
                result.update(status=receipt["status"], published=True, active=active or receipt["status"] == "ok")
            if result["status"] == "ok":
                result["balance"] = message["balance"]
            return result


def disable(home: Path):
    with _profile(home) as (_, expected):
        with collector.exclusive(home) as folder:
            if collector.isolated_active(folder, expected):
                (folder / MARKER).unlink()
    return {"status": "ok", "active": False}
