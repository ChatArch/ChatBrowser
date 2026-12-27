"""Synthetic Gemini profile, native messaging and isolation tests."""
import base64
import hashlib
from datetime import datetime, timezone
from io import BytesIO
import json
import struct
import sys

from click.testing import CliRunner
import pytest

pytest.importorskip("fcntl")
from chatbrowser import gemini_web as web, collector, installer
from chatbrowser.cli import main

NOW = datetime(2026, 12, 31, 15, 0, tzinfo=timezone.utc)
CLIENT = "d60ea525-9ab7-4ebb-87f4-b692718e13a4"
OTHER = "90eaecfc-5685-4999-a36f-cdb285ab4c66"
DIGEST = "a0" * 32
SOURCE = "google-ai-test"
SNAP = "glance/private/google-ai/google-ai-test.browser.json"
USAGE = {"5h":{"used_percent":0,"reset_at":"2026-12-31T17:00:00Z"},
         "weekly":{"used_percent":35,"reset_at":"2027-01-01T17:00:00Z"}}
OK = dict(client=CLIENT, op="record", status="ok", identity=DIGEST, usage=USAGE)


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path.resolve()))
    home = tmp_path.resolve() / "private root"
    monkeypatch.setenv("CHATARCH_HOME", str(home))
    return home


def cli(*args, data=None):
    return CliRunner().invoke(main, ["collector","gemini-web",*args], input=data)


def test_native_host_isolated_install(root):
    assert cli("install").exit_code == 0 and not root.exists()
    installer.install(True)
    main_receipt = (root/"chatbrowser/collector/install.json").read_bytes()
    for _ in range(2):
        assert cli("install","--apply").exit_code == 0
    d = root / "chatbrowser/gemini-web"
    manifest = collector.load(d/"extension/manifest.json")
    assert manifest["host_permissions"] == ["https://gemini.google.com/*"]
    assert set(manifest["permissions"]) == {"scripting","nativeMessaging","alarms","storage"}
    public = base64.b64decode(manifest["key"])
    ident = "".join(chr(97+int(c,16)) for c in hashlib.sha256(public).hexdigest()[:32])
    assert web.ORIGIN == "chrome-extension://" + ident + "/"
    native = collector.load(installer._manifest_path().with_name(web.HOST+".json"))
    assert native["allowed_origins"] == [web.ORIGIN] and native["name"] == web.HOST
    assert native["path"] == str(d/"native-host")
    assert "-m chatbrowser.gemini_web" in (d/"native-host").read_text()
    assert (root/"chatbrowser/collector/install.json").read_bytes() == main_receipt
    assert not (d/"extension/waiting.html").exists()
    assert not (root/"chatbrowser/collector/extension/waiting.html").exists()
    assert (d/"extension/window.js").read_bytes() == (root/"chatbrowser/collector/extension/window.js").read_bytes()
    (d/"extension/reader.js").write_text("unmanaged")
    assert cli("install","--apply").exit_code != 0


def test_bind_and_status_do_not_print_identifiers(root):
    for value in ("user@example.invalid", DIGEST.upper(), DIGEST+"\njunk", "a"*63):
        r = cli("bind",SOURCE,"--apply",data=value)
        assert r.exit_code != 0 and value not in r.output
    assert cli("bind","../bad","--apply",data=DIGEST).exit_code != 0
    assert cli("bind",SOURCE,"--apply",data=DIGEST+"\n").exit_code == 0
    assert cli("bind",SOURCE,"--apply",data=DIGEST).exit_code == 0
    assert cli("bind","google-ai-replace","--apply",data=DIGEST).exit_code != 0
    assert cli("bind",SOURCE,"--apply",data="b"*64).exit_code != 0
    r = cli("status","--output","json")
    assert json.loads(r.output)["bound"] and SOURCE not in r.output and DIGEST not in r.output


def test_pair_on_first_match_then_refuse_other_profiles(root):
    web.bind(root,SOURCE,DIGEST)
    assert web.dispatch(root, dict(client=OTHER,op="settings")) == {"ok":True,"expected":DIGEST}
    assert web.dispatch(root, dict(OK, client=OTHER,identity="c"*64),NOW)["status"]=="account_mismatch"
    assert not web.status(root)["paired"] and not (root/SNAP).exists()
    receipt = web.dispatch(root,OK,NOW)
    assert receipt["status"]=="ok" and web.status(root)["paired"]
    snapshot = collector.load(root/SNAP)
    assert snapshot == {"id":SOURCE,"account_sha256":DIGEST,"schema":1,"gemini_usage":{
        **USAGE,"observed_at":"2026-12-31T15:00:00Z"},"status":"ok",
        "attempted_at":"2026-12-31T15:00:00Z","last_success_at":"2026-12-31T15:00:00Z"}
    assert (root/SNAP).stat().st_mode & 0o777 == 0o600
    assert not (root/"chatbrowser/collector").exists()
    assert web.dispatch(root,dict(OK,client=OTHER))["error"]=="wrong_profile"
    assert collector.load(root/SNAP)==snapshot
    for status in web.FAILURES:
        web.dispatch(root,OK,NOW)
        web.dispatch(root,dict(client=CLIENT,op="record",status=status),NOW)
        assert collector.load(root/SNAP)["gemini_usage"] is None
        assert web.status(root)["last_success_at"] is None


@pytest.mark.parametrize("delta", [
    {"used_percent":True},{"used_percent":101},{"used_percent":float("nan")},{"used_percent":-1},
    {"reset_at":"2026-12-31T15:00:00Z"},{"reset_at":"2027-01-02T18:00:00Z"},
    {"email":"canary"},{"reset_at":123},{"reset_at":"2026-12-31T16:61:00Z"}])
def test_reject_untrusted_window(root,delta):
    web.bind(root,SOURCE,DIGEST)
    event = dict(OK,usage={**USAGE,"5h":{**USAGE["5h"],**delta}})
    assert web.dispatch(root,event,NOW)["status"]=="invalid_data"
    assert not (root/SNAP).exists()


def test_forbid_cross_origin_unknown_fields_and_symlinks(root):
    web.bind(root,SOURCE,DIGEST)
    def request(origin,msg):
        data=json.dumps(msg).encode()
        stream=BytesIO(struct.pack("=I",len(data))+data)
        buf=BytesIO()
        rc=collector.serve(root,origin,stream,buf,gemini_web=True)
        return rc,json.loads(buf.getvalue()[4:]) if not rc else None
    assert request(collector.ORIGIN,OK)==(1,None)
    assert request(web.ORIGIN,dict(OK,path="/other"))[1]["error"]=="host_error"
    assert request(web.ORIGIN,dict(op="settings",client=CLIENT))[1]["expected"]==DIGEST
    attack=root/"glance"
    attack.symlink_to(root.parent,target_is_directory=True)
    with pytest.raises(ValueError):
        web.dispatch(root,OK,NOW)
    assert not (root.parent/"private").exists()
