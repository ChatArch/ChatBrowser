"""Which paired Chrome sources have missed a normal collection opportunity?"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

_GRACE = timedelta(seconds=30)
_FREE = "gemini-api-free"
_ULTRA = "gemini-ultra-credit"
_SOURCES = ("azure-student-credit", "openai-api-credit", _FREE, _ULTRA)
_TRANSIENT = ("network_error", "timeout", "browser_error", "invalid_data", "availability_redirect", "host_error")


def _attempt(row: dict) -> datetime | None:
    stamp = row.get("attempted_at")
    if not isinstance(stamp, str) or len(stamp) > 48:
        return None
    try:
        parsed = datetime.fromisoformat(stamp[:-1] + "+00:00" if stamp.endswith("Z") else stamp)
        return parsed.astimezone(timezone.utc) if parsed.tzinfo is not None else None
    except (ValueError, OverflowError):
        return None


def due_sources(channel: str, status: dict, now: datetime) -> list[str]:
    """Use native attempt times only. Short retries and early resets belong to Chrome."""
    if channel not in ("collector", "gemini-web"):
        raise ValueError("Unknown collector channel")
    if now.utcoffset() is None:
        raise ValueError("An aware datetime is required")
    if not isinstance(status, dict) or status.get("paired") is not True:
        return []
    now = now.astimezone(timezone.utc)
    if channel == "gemini-web":
        if status.get("bound") is not True:
            return []
        state = status.get("status")
        last = _attempt(status)
        if last is None:
            return [channel] if state == "pending" else []
        if state in ("ok", "network_error", "invalid_data", "host_error"):
            interval = timedelta(minutes=30)
        elif state in ("auth_error", "account_mismatch"):
            interval = timedelta(days=1)
        else:
            return []
        return [channel] if now - last >= interval + _GRACE else []

    # 09:00 Beijing is 01:00 UTC. Let the normal daily alarm run first,
    # even when the previous hourly observation is already overdue.
    start = now.replace(hour=1, minute=0, second=0, microsecond=0)
    if now < start:
        start -= timedelta(days=1)
    rows = status.get("sources")
    if now - start < _GRACE or not isinstance(rows, list):
        return []
    due = []
    for row in rows:
        if not isinstance(row, dict) or row.get("bound") is not True:
            continue
        source = row.get("source")
        if source not in _SOURCES or source in due:
            continue
        last = _attempt(row)
        state = row.get("status")
        if last is None:
            if state in ("pending", "invalid_data"):
                due.append(source)
            continue
        hourly = ((source == _FREE and state == "ok")
                  or (source in (_FREE, _ULTRA) and state in _TRANSIENT))
        if last < start or (hourly and now - last >= timedelta(hours=1) + _GRACE):
            due.append(source)
    return due
