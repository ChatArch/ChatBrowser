"""macOS fallback for paired collectors. Only local receipts determine freshness."""
from __future__ import annotations

from datetime import datetime, timezone
import fcntl
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from . import collector, installer
from .wake_schedule import due_sources

PROFILE = re.compile(r"Default|Profile [1-9][0-9]{0,4}")
CHROME = "/Applications/Google Chrome.app"
# A due DOM reader must wait for a normal window in its own profile.
_DIRECT = frozenset({"azure-student-credit"})


def _running() -> bool:
    probe = subprocess.run(
        ["/usr/bin/pgrep", "-x", "-u", str(os.getuid()), "Google Chrome"],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        timeout=3, check=False,
    )
    if probe.returncode not in (0, 1):
        raise OSError("Cannot determine Chrome state")
    return probe.returncode == 0


def _start(*extra):
    subprocess.run(
        ["/usr/bin/open", "-g", "-n", "-a", CHROME, "--args", "--no-startup-window", *extra],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        timeout=10, check=True,
    )


def _launch(profile: str) -> None:
    # Ask Chrome to load an existing profile without a URL, debugging interface
    # or startup window. Chrome itself owns all sessions and handles singletons.
    profile_path = Path.home() / "Library/Application Support/Google/Chrome" / profile
    if not profile_path.is_dir() or profile_path.is_symlink():
        raise OSError("Chrome profile directory unavailable")
    # A cold launch with an explicit profile can alter Chrome's last-used
    # profile selection. Let it initialize normally before forwarding the hint.
    if not _running():
        _start()
        for _ in range(10):
            time.sleep(1)
            if _running():
                break
        else:
            raise OSError("Chrome did not start")
    _start("--profile-directory=" + profile)


def _plan(root, channel, profile, now, apply):
    # Keep accepting the legacy --gemini-profile option without probing or
    # launching a profile that cannot obtain a receipt without a visible tab.
    if channel != "collector":
        return {"channel": channel, "sources": [], "action": "idle"}
    directory = root / "chatbrowser/wake"
    path = directory / (channel + ".json")
    installer._check_path(path)
    previous = collector.load(path)
    current = installer.status()
    sources = sorted(_DIRECT.intersection(due_sources(channel, current, now)))
    result = {"channel": channel, "sources": sources, "action": "idle"}
    # Older requests could contain mixed DOM and background receipts. Changes
    # to DOM readers must neither reset the cooldown nor signal completion.
    previous_stamps = previous.get("receipts", {})
    if not isinstance(previous_stamps, dict):
        raise ValueError("Invalid wake reservation")
    prior = {k: v for k, v in previous_stamps.items() if k in _DIRECT}
    direct = {r["source"]: r.get("attempted_at") for r in current.get("sources", ())
              if isinstance(r, dict) and r.get("source") in _DIRECT and r.get("bound") is True}
    if not sources:
        if (apply and previous.get("pending") and current.get("paired") is True
                and any(direct.get(k) and direct[k] != v for k, v in prior.items())):
            collector.save(path, {**previous, "pending": False, "resolved_at": int(now.timestamp())})
        return result

    stamps = {k: direct[k] for k in sources}
    instant = int(now.timestamp())
    count = 0
    if previous.get("pending") and prior == stamps and previous.get("profile") == profile:
        count = previous["attempts"]
        cooldown = 600 if count == 1 else 3600
        elapsed = instant - previous["requested_at"]
        if 0 <= elapsed < cooldown:
            result.update(action="waiting", retry_in_seconds=cooldown - elapsed)
            return result
    if not apply:
        return {**result, "action": "would-request"}
    receipt = {"pending": True, "requested_at": instant, "profile": profile,
               "attempts": count + 1, "receipts": stamps}
    # Reserve before launching, including if Launch Services hangs or fails.
    collector.save(path, receipt)
    try:
        _launch(profile)
    except (OSError, subprocess.SubprocessError):
        collector.save(path, {**receipt, "launch": "failed"})
        return {**result, "action": "launch_failed"}
    collector.save(path, {**receipt, "launch": "requested"})
    return {**result, "action": "requested"}


def wake(*, credits=None, gemini=None, apply=False):
    if sys.platform != "darwin":
        raise ValueError("macOS required")
    targets = [(ch, p) for ch, p in (("collector", credits), ("gemini-web", gemini)) if p is not None]
    if not targets or any(not PROFILE.fullmatch(p) for _, p in targets):
        raise ValueError("Invalid Chrome profile directory")
    if len(targets) > 1 and credits == gemini:
        raise ValueError("Separate profiles required")
    root = installer.home()
    now = datetime.now(timezone.utc)

    def collect():
        output = []
        for channel, profile in targets:
            try:
                row = _plan(root, channel, profile, now, apply)
            except (OSError, ValueError, TypeError, KeyError, RecursionError, OverflowError):
                row = {"channel": channel, "sources": [], "action": "invalid_state"}
            output.append(row)
        return {"collectors": output}

    if not apply or credits is None:
        return collect()
    directory = root / "chatbrowser/wake"
    installer._check_path(directory)
    collector._directory(directory.parent)
    collector._directory(directory)
    lock = os.open(directory / "wake.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, "a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        return collect()
