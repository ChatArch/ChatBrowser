"""User-scoped Chrome collector installation. Imported only on supported hosts."""

from __future__ import annotations

from datetime import datetime
from hashlib import sha256
from importlib.resources import files
import json
import os
from pathlib import Path
import shlex
import sys

from . import collector


def _check_path(path: Path) -> None:
    if not path.is_absolute() or ".." in path.parts or path.is_symlink() or any(
        parent.is_symlink() for parent in path.parents
    ):
        raise ValueError("unsafe collector path")


def home() -> Path:
    root = Path(os.environ.get("CHATARCH_HOME") or Path.home() / ".chatarch").expanduser()
    _check_path(root / "chatbrowser/collector/bindings.json")
    return root


def _manifest_path() -> Path:
    if sys.platform == "darwin":
        chrome = Path.home() / "Library/Application Support/Google/Chrome"
    elif sys.platform.startswith("linux"):
        chrome = Path.home() / ".config/google-chrome"
    else:
        raise ValueError("unsupported Chrome platform")
    return chrome / "NativeMessagingHosts" / (collector.HOST + ".json")


def _artifacts(root: Path, folder: Path, manifest: Path, *, gemini_web=False) -> dict[Path, bytes]:
    provider = collector
    if gemini_web:
        from . import gemini_web as provider
    launcher = folder / "native-host"
    script = (
        "#!/bin/sh\n"
        f"export CHATARCH_HOME={shlex.quote(str(root))}\n"
        f'exec {shlex.quote(sys.executable)} -I -m {provider.__name__} "$@"\n'
    )
    host = {
        "name": provider.HOST,
        "description": "ChatBrowser subscription collector",
        "path": str(launcher),
        "type": "stdio",
        "allowed_origins": [provider.ORIGIN],
    }
    extension = folder / "extension"
    payload = {
        extension / item.name: item.read_bytes()
        for item in files("chatbrowser").joinpath("gemini_web_extension" if gemini_web else "extension").iterdir()
        if item.is_file() and item.name.endswith((".js", ".html", ".css", ".json"))
    }
    if gemini_web:
        for name in ("window.js", "waiting.html"):
            payload[extension / name] = files("chatbrowser").joinpath("extension", name).read_bytes()
        required = {"reader.js", "worker.js", "popup.html", "popup.js", "popup.css"}
        if not all(extension / name in payload for name in required):
            raise ValueError("incomplete Gemini collector")
    if extension / "manifest.json" not in payload:
        raise ValueError("missing Chrome manifest")
    payload[launcher] = script.encode()
    payload[manifest] = (json.dumps(host, indent=2) + "\n").encode()
    return payload


def install(apply: bool, *, gemini_web=False) -> dict:
    root = home()
    folder = root / "chatbrowser/collector"
    manifest = _manifest_path()
    host = collector.HOST
    if gemini_web:
        from .gemini_web import HOST
        host = HOST
        manifest = manifest.with_name(host + ".json")
        folder = root / "chatbrowser/gemini-web"
    payload = _artifacts(root, folder, manifest, gemini_web=gemini_web)
    receipt = folder / "install.json"

    def check_targets():
        _check_path(receipt)
        previous = collector.load(receipt)
        if receipt.exists() and (previous.get("host") != host or not isinstance(previous.get("files"), dict)):
            raise ValueError("unmanaged receipt")
        for path, content in payload.items():
            _check_path(path)
            if not path.exists():
                continue
            if not path.is_file() or path.stat().st_uid != os.getuid() or path.stat().st_size > 4 * 1024 * 1024:
                raise ValueError("unsafe collector destination")
            current = path.read_bytes()
            # Identical files may remain after an interrupted first installation.
            if current != content and previous.get("files", {}).get(str(path)) != sha256(current).hexdigest():
                raise ValueError("unmanaged collector destination")

    check_targets()
    if apply:
        with collector.exclusive(root, gemini_web=gemini_web):
            check_targets()
            for path, content in payload.items():
                collector.atomic(path, content, 0o700 if path == folder / "native-host" else 0o600)
            collector.save(receipt, {"host": host, "files": {
                str(path): sha256(content).hexdigest() for path, content in payload.items()
            }})
    return {"mode": "installed" if apply else "dry-run", "extension": str(folder / "extension"),
            "native_host": str(manifest)}


def _timestamp(value) -> str | None:
    if not isinstance(value, str) or not value.endswith("Z"):
        return None
    try:
        parsed = datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError:
        return None
    return parsed.isoformat(timespec="seconds").replace("+00:00", "Z")


def status() -> dict:
    root = home()
    folder = root / "chatbrowser/collector"
    bindings = collector.load(folder / "bindings.json")
    pairing = collector.load(folder / "paired.json")
    rows = []
    for kind, alias in collector.SINKS.items():
        path = root / "glance/private" / kind / (alias + ".browser.json")
        _check_path(path)
        try:
            snapshot = collector.load(path)
        except (ValueError, RecursionError):
            snapshot = {"status": "invalid_data"}
        state = snapshot.get("status", "pending")
        failures = collector.GEMINI_FAILURES if kind == collector.GEMINI else collector.FAILURES
        if not isinstance(state, str) or state not in failures | {"ok", "pending"}:
            state = "invalid_data"
        rows.append({"source": kind, "bound": bool(collector.DIGEST.fullmatch(str(bindings.get(kind)))),
                     "status": state, "attempted_at": _timestamp(snapshot.get("attempted_at")),
                     "last_success_at": _timestamp(snapshot.get("last_success_at"))})
    return {"paired": bool(collector.DIGEST.fullmatch(str(pairing.get("client")))), "sources": rows}
