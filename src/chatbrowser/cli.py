"""CLI entrypoint for chatbrowser."""

from __future__ import annotations

import json
from dataclasses import asdict, is_dataclass
from typing import Any

import click
from chatstyle import add_tree_option

from chatbrowser import __version__
from chatbrowser.backends import backend_list_payload
from chatbrowser.doctor import doctor_payload
from chatbrowser.registry import (
    RegistryError,
    connect_session,
    create_profile,
    disconnect_session,
    get_profile,
    get_session,
    list_profiles,
    list_sessions,
    parse_labels,
    profile_path,
    profile_status,
)

OUTPUT_CHOICES = click.Choice(["text", "json"])


def _jsonable(value: Any) -> Any:
    if is_dataclass(value):
        return asdict(value)
    if isinstance(value, dict):
        return {key: _jsonable(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_jsonable(item) for item in value]
    return value


def _emit(payload: Any, *, output: str = "text", text: str | None = None) -> None:
    """Render a payload in text or JSON form."""

    serializable = _jsonable(payload)
    if output == "json":
        click.echo(json.dumps(serializable, ensure_ascii=False, indent=2, sort_keys=True))
        return
    if text is not None:
        click.echo(text)
        return
    if isinstance(serializable, dict):
        for key, value in serializable.items():
            click.echo(f"{key}: {value}")
    else:
        click.echo(serializable)


def _handle_error(exc: RegistryError) -> None:
    raise click.ClickException(str(exc)) from exc


@click.group(
    name="chatbrowser",
    context_settings={"help_option_names": ["-h", "--help"]},
    invoke_without_command=True,
    no_args_is_help=True,
)
@click.version_option(__version__, prog_name="chatbrowser")
@add_tree_option(renderer_options={"root_name": "chatbrowser"})
def main() -> None:
    """ChatBrowser browser runtime metadata CLI."""


@main.command(name="doctor")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def doctor_command(output: str) -> None:
    """Check ChatBrowser without installing or changing browser state."""

    payload = doctor_payload()
    _emit(payload, output=output, text=f"chatbrowser {payload['version']} ok")


@main.group(name="backend")
def backend_group() -> None:
    """Discover browser backend executables."""


@backend_group.command(name="list")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def backend_list_command(output: str) -> None:
    """List known browser backends without installing them."""

    payload = backend_list_payload()
    if output == "text":
        lines = []
        for backend in payload["backends"]:  # type: ignore[index]
            status = "usable" if backend["usable"] else f"missing ({backend['reason']})"
            lines.append(f"{backend['name']}: {status}")
        _emit(payload, output=output, text="\n".join(lines))
    else:
        _emit(payload, output=output)


@backend_group.command(name="show")
@click.argument("name")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def backend_show_command(name: str, output: str) -> None:
    """Show one backend descriptor."""

    payload = backend_list_payload()
    for backend in payload["backends"]:  # type: ignore[index]
        if backend["name"] == name:
            _emit({"backend": backend}, output=output)
            return
    raise click.ClickException(f"Backend {name!r} is unknown.")


@backend_group.command(name="resolve")
@click.argument("name")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def backend_resolve_command(name: str, output: str) -> None:
    """Resolve one backend executable path."""

    backend_show_command.callback(name=name, output=output)  # type: ignore[attr-defined]


@main.group(name="profile")
def profile_group() -> None:
    """Manage isolated browser profiles."""


@profile_group.command(name="list")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def profile_list_command(output: str) -> None:
    """List registered profiles."""

    try:
        payload = {"profiles": list_profiles()}
    except RegistryError as exc:
        _handle_error(exc)
    if output == "text":
        names = [profile["name"] for profile in payload["profiles"]]
        _emit(payload, output=output, text="\n".join(names) if names else "No profiles registered.")
    else:
        _emit(payload, output=output)


@profile_group.command(name="create")
@click.argument("name")
@click.option("--path", "profile_dir", type=click.Path(path_type=str, file_okay=False), default=None)
@click.option("--backend", "backend", default="chrome-for-testing", show_default=True)
@click.option("--label", "labels", multiple=True, help="Attach non-sensitive metadata as key=value.")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def profile_create_command(
    name: str,
    profile_dir: str | None,
    backend: str,
    labels: tuple[str, ...],
    output: str,
) -> None:
    """Create or register a profile directory."""

    try:
        record = create_profile(name, path=profile_dir, backend=backend, labels=parse_labels(labels))
    except RegistryError as exc:
        _handle_error(exc)
    _emit({"profile": record}, output=output, text=f"Profile {record.name}: {record.path}")


@profile_group.command(name="show")
@click.argument("name")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def profile_show_command(name: str, output: str) -> None:
    """Show non-sensitive profile metadata."""

    try:
        profile = get_profile(name)
    except RegistryError as exc:
        _handle_error(exc)
    _emit({"profile": profile}, output=output)


@profile_group.command(name="path")
@click.argument("name")
@click.option("--kind", "kind", default="root", show_default=True, type=click.Choice(["root", "downloads", "logs", "run"]))
def profile_path_command(name: str, kind: str) -> None:
    """Print a profile-related path."""

    try:
        root = profile_path(name)
    except RegistryError as exc:
        _handle_error(exc)
    paths = {
        "root": root,
        "downloads": root / "Downloads",
        "logs": root / "logs",
        "run": root / "run",
    }
    click.echo(str(paths[kind]))


@profile_group.command(name="status")
@click.argument("name")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def profile_status_command(name: str, output: str) -> None:
    """Show non-sensitive profile status."""

    try:
        payload = profile_status(name)
    except RegistryError as exc:
        _handle_error(exc)
    _emit(payload, output=output)


@main.group(name="session")
def session_group() -> None:
    """Read registered browser sessions."""


@session_group.command(name="list")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def session_list_command(output: str) -> None:
    """List registered sessions."""

    try:
        payload = {"sessions": list_sessions()}
    except RegistryError as exc:
        _handle_error(exc)
    if output == "text":
        ids = [session["id"] for session in payload["sessions"]]
        _emit(payload, output=output, text="\n".join(ids) if ids else "No sessions registered.")
    else:
        _emit(payload, output=output)


@session_group.command(name="show")
@click.argument("session_id")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def session_show_command(session_id: str, output: str) -> None:
    """Show one session record."""

    try:
        session = get_session(session_id)
    except RegistryError as exc:
        _handle_error(exc)
    _emit({"session": session}, output=output)


@session_group.command(name="endpoint")
@click.argument("session_id")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def session_endpoint_command(session_id: str, output: str) -> None:
    """Print the CDP endpoint for a registered session."""

    try:
        session = get_session(session_id)
    except RegistryError as exc:
        _handle_error(exc)
    payload = {"session": session_id, "cdp_url": session["cdp_url"], "owned": session.get("owned", False)}
    _emit(payload, output=output, text=str(session["cdp_url"]))


@main.group(name="collector")
def collector_group() -> None:
    """Manage the local Chrome subscription collector."""


def _collector_installer():
    import sys

    if sys.platform != "darwin" and not sys.platform.startswith("linux"):
        raise click.ClickException("The Chrome collector requires macOS or Linux.")
    from chatbrowser import installer

    return installer


@collector_group.command(name="install")
@click.option("--apply", is_flag=True, help="Write the Chrome collector files.")
def collector_install(apply: bool) -> None:
    """Preview or install the Chrome collector and native host."""
    installer = _collector_installer()
    try:
        _emit(installer.install(apply))
    except (OSError, ValueError, RecursionError):
        raise click.ClickException("Installation blocked. Check permissions, symlinks and unmanaged files.") from None


class _PrivateBind(click.Command):
    def parse_args(self, ctx: click.Context, args: list[str]) -> list[str]:
        # Click's default usage errors include unexpected arguments verbatim.
        try:
            return super().parse_args(ctx, args)
        except click.UsageError:
            raise click.UsageError("Specify the source and --apply. Pipe the identifier only on stdin.", ctx) from None


@collector_group.command(name="bind", cls=_PrivateBind)
@click.argument("source", type=click.Choice([
    "azure-student-credit", "openai-api-credit", "gemini-api-free", "gemini-ultra-credit",
]))
@click.option("--apply", is_flag=True, required=True, help="Store the digest of the identifier read from stdin.")
def collector_bind(source: str, apply: bool) -> None:
    """Bind via stdin. For gemini-ultra-credit pipe only the SHA-256 hex digest of the trimmed lowercase email."""
    installer = _collector_installer()
    from chatbrowser import collector

    stream = click.get_binary_stream("stdin")
    if stream.isatty():
        raise click.ClickException("Pipe one identifier to stdin.")
    try:
        value = stream.read(128)
        if len(value) >= 128:
            raise ValueError
        collector.bind(installer.home(), source, value.decode("ascii").removesuffix("\n").removesuffix("\r"))
    except (OSError, ValueError, RecursionError):
        raise click.ClickException("Cannot bind source. Check identifier, existing binding and permissions.") from None
    click.echo(f"Bound {source}.")


@collector_group.command(name="status")
@click.option("--output", default="text", show_default=True, type=OUTPUT_CHOICES)
def collector_status(output: str) -> None:
    """Show pairing, configured sources and collection times without identifiers."""
    installer = _collector_installer()
    try:
        payload = installer.status()
    except (OSError, ValueError, RecursionError):
        raise click.ClickException("Cannot read collector status. Check local state and permissions.") from None
    lines = ["paired: " + ("yes" if payload["paired"] else "no")]
    for row in payload["sources"]:
        lines.append(f"{row['source']}  bound={row['bound']}  status={row['status']}  "
                     f"attempted_at={row['attempted_at'] or '-'}  last_success_at={row['last_success_at'] or '-'}")
    _emit(payload, output=output, text="\n".join(lines))


@main.command(name="connect")
@click.option("--cdp-url", "cdp_url", required=True, help="Existing localhost http CDP endpoint, for example http://127.0.0.1:9229.")
@click.option("--as-session-name", "session_id", required=True, help="Local session name to register.")
@click.option("--profile", "profile", default=None, help="Optional registered profile alias.")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def connect_command(cdp_url: str, session_id: str, profile: str | None, output: str) -> None:
    """Register an existing CDP endpoint without taking ownership."""

    try:
        record = connect_session(cdp_url=cdp_url, session_id=session_id, profile=profile)
    except RegistryError as exc:
        _handle_error(exc)
    _emit({"session": record}, output=output, text=f"Session {record.id}: {record.cdp_url}")


@main.command(name="disconnect")
@click.argument("session_id")
@click.option("--output", "output", default="text", show_default=True, type=OUTPUT_CHOICES)
def disconnect_command(session_id: str, output: str) -> None:
    """Remove a local session record without closing external browsers."""

    try:
        record = disconnect_session(session_id)
    except RegistryError as exc:
        _handle_error(exc)
    _emit({"session": record, "closed_browser": False}, output=output, text=f"Disconnected {session_id}")


if __name__ == "__main__":
    main()


@collector_group.group(name="gemini-web")
def gemini_web_group():
    """Manage a separate Chrome profile for one Gemini personal subscription."""


@gemini_web_group.command(name="install")
@click.option("--apply", is_flag=True, help="Install the dedicated Gemini collector and native host.")
def gemini_web_install(apply):
    """Preview or install the independent Gemini usage collector."""
    try:
        _emit(_collector_installer().install(apply, gemini_web=True))
    except (OSError, ValueError, RecursionError):
        raise click.ClickException("Cannot install Gemini collector. Check paths and ownership.") from None


@gemini_web_group.command(name="bind", cls=_PrivateBind)
@click.argument("source_id")
@click.option("--apply", is_flag=True, required=True)
def gemini_web_bind(source_id, apply):
    """Bind a named Google AI row using only the email SHA-256 digest on stdin."""
    installer = _collector_installer()
    from . import gemini_web
    stream = click.get_binary_stream("stdin")
    if stream.isatty():
        raise click.ClickException("Pipe one digest to stdin.")
    try:
        value = stream.read(68).decode("ascii").removesuffix("\n").removesuffix("\r")
        gemini_web.bind(installer.home(), source_id, value)
    except (OSError, ValueError, TypeError, RecursionError):
        raise click.ClickException("Cannot bind Gemini source. Check its ID, digest and existing binding.") from None
    click.echo("Bound Gemini web source.")


@gemini_web_group.command(name="status")
@click.option("--output", default="text", show_default=True, type=OUTPUT_CHOICES)
def gemini_web_status(output):
    """Show only Gemini pairing, status and observation times."""
    installer = _collector_installer()
    from . import gemini_web
    try:
        _emit(gemini_web.status(installer.home()), output=output)
    except (OSError, ValueError, TypeError, RecursionError):
        raise click.ClickException("Cannot read Gemini collector state.") from None


@collector_group.group(name="openai")
def openai_group() -> None:
    """Manage a dedicated Chrome profile for OpenAI grants."""


def _openai_command(action: str, **options: Any) -> None:
    installer = _collector_installer()
    try:
        from . import openai_profile

        result = getattr(openai_profile, action)(installer.home(), **options)
    except ImportError:
        result = {"status": "dependency_missing"}
    except (OSError, ValueError, RecursionError):
        result = {"status": "invalid_state"}
    _emit(result, output="json")
    if result.get("status") != ("login_opened" if action == "login" else "ok"):
        raise click.exceptions.Exit(1)


@openai_group.command(name="login")
def openai_login() -> None:
    """Open the dedicated Chrome profile. Sign in manually and close its window."""
    _openai_command("login")


@openai_group.command(name="check")
@click.option("--activate", is_flag=True, help="Switch writers only after a successful project and grant check.")
def openai_check(activate: bool) -> None:
    """Check the bound project's grants in the dedicated profile."""
    _openai_command("check", activate=activate)


@openai_group.command(name="disable")
def openai_disable() -> None:
    """Return OpenAI grant collection to the paired Chrome profile."""
    _openai_command("disable")


@collector_group.command(name="wake")
@click.option("--credits-profile", help="Existing Chrome directory for the original collector.")
@click.option("--gemini-profile", help="Compatibility option. The Gemini collector waits for an existing window.")
@click.option("--apply", is_flag=True, help="Request background startup only for an overdue direct Azure check.")
@click.option("--output", default="text", show_default=True, type=OUTPUT_CHOICES)
def collector_wake(credits_profile, gemini_profile, apply, output):
    """Optionally wake the paired Chrome profile for a direct Azure check on macOS."""
    import sys
    if sys.platform != "darwin":
        raise click.ClickException("Profile wake is supported on macOS only.")
    from .macos_wake import wake
    try:
        result = wake(credits=credits_profile, gemini=gemini_profile, apply=apply)
    except (OSError, TypeError, ValueError, RecursionError):
        raise click.ClickException("Check the collector state and existing, distinct Chrome directory names.") from None
    _emit(result, output=output)
    if any(r["action"] in ("launch_failed", "invalid_state") for r in result["collectors"]):
        raise click.exceptions.Exit(1)
