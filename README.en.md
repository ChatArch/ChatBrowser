<div align="center">
    <a href="https://pypi.python.org/pypi/ChatBrowser">
        <img src="https://img.shields.io/pypi/v/ChatBrowser.svg" alt="PyPI version" />
    </a>
    <a href="https://github.com/ChatArch/ChatBrowser/actions/workflows/ci.yml">
        <img src="https://github.com/ChatArch/ChatBrowser/actions/workflows/ci.yml/badge.svg" alt="Tests" />
    </a>
    <a href="https://arch.gh.wzhecnu.cn/ChatBrowser/">
        <img src="https://img.shields.io/badge/docs-mkdocs-blue.svg" alt="Documentation" />
    </a>
</div>

<div align="center">

[English](README.en.md) | [简体中文](README.md)
</div>

# ChatBrowser

ChatBrowser provides browser backend discovery, profile metadata, local loopback CDP registration, session endpoint lookup and an optional Chrome subscription collector.

Documentation entry: <https://arch.gh.wzhecnu.cn/ChatBrowser/en/>

## Boundaries

```text
ChatUp       = setup / install / configure
ChatBrowser  = browser backend / profile metadata / session endpoint / CDP registry / subscription collector
Wechatsync   = platform adapter / auth check / draft write
ChatPost     = post/task orchestration / multi-platform publishing workflow
```

Browser state inside profile directories remains owned by the browser. `--label` accepts only non-sensitive metadata keys; sensitive keys such as `token`, `password`, `cookie`, `account`, `api_key`, `auth`, `login`, and `session` are rejected.

## Quick Start

```bash
pip install ChatBrowser
chatbrowser --help
chatbrowser --tree
chatbrowser --tree-brief
chatbrowser doctor --output json
chatbrowser backend list --output json
```

Register an existing browser profile directory:

```bash
chatbrowser profile create zhihu-test \
  --path /path/to/browser-profile \
  --backend chrome-for-testing \
  --output json

chatbrowser profile show zhihu-test --output json
chatbrowser profile path zhihu-test
```

Attach an already-running local loopback CDP endpoint (`http://127.0.0.1:<port>`, `http://localhost:<port>`, or IPv6 localhost, with no userinfo, path, query string, or fragment) without taking ownership of the browser:

```bash
chatbrowser connect \
  --cdp-url http://127.0.0.1:9229 \
  --as-session-name zhihu-test-existing \
  --profile zhihu-test \
  --output json

chatbrowser session endpoint zhihu-test-existing
chatbrowser disconnect zhihu-test-existing
```

## Current CLI

Top-level tree readback comes from ChatStyle's shared Click runtime: `chatbrowser --tree` includes parameter signatures by default, while `chatbrowser --tree-brief` keeps command nodes and descriptions but omits signatures. The tree below is a simplified overview.

```text
chatbrowser
├── doctor
├── backend
│   ├── list
│   ├── show <name>
│   └── resolve <name>
├── profile
│   ├── list
│   ├── create <name>
│   ├── show <name>
│   ├── path <name>
│   └── status <name>
├── session
│   ├── list
│   ├── show <session-id>
│   └── endpoint <session-id>
├── collector
│   ├── install [--apply]
│   ├── bind azure-student-credit|openai-api-credit|gemini-api-free|gemini-ultra-credit --apply
│   └── status [--output text|json]
├── connect
└── disconnect <session-id>
```

## Development Checks

```bash
pip install -e ".[dev,docs]"
python -m pytest -q
node --test tests/extension/*.mjs
python -m build
mkdocs build --strict
```

Keep the CLI thin when adding commands: implement importable Python APIs first, then call them from Click commands.

## Chrome subscription collector

Install the package in a persistent environment on macOS or Linux. In that environment run the following commands. The first command previews the paths. Each bind reads one identifier from a pipe (Azure subscription UUID, OpenAI project ID, Google Cloud project ID or the account digest described below). Feed only the identifier, never a key or a login secret. Bind only the sources you need.

```text
chatbrowser collector install
chatbrowser collector install --apply
chatbrowser collector bind azure-student-credit --apply
chatbrowser collector bind openai-api-credit --apply
chatbrowser collector bind gemini-api-free --apply
chatbrowser collector bind gemini-ultra-credit --apply
chatbrowser collector status --output json
```

Load the printed extension directory as an unpacked extension in the intended Chrome profile. The first profile pairs with the local host. Use the popup for individual checks or to reopen the provider for sign-in. Reload the extension after upgrading its files.

The paired extension checks the Azure balance page directly. Chrome handles sign-in for this request. The worker reads only the embedded balance data, checks the subscription, amounts and dates, and stops on a sign-in redirect. It never opens a window or a tab for this request.

For sources that require a rendered page, when the paired Chrome profile is running without normal windows, the collector creates a temporary minimized window. It only removes an untouched placeholder. A revised parser can recheck a previously unrecognized page once.

On a temporary failure the collector retries the affected source after 5 and 30 minutes. This short retry budget resets daily at 09:00 Shanghai time. Missed retries are combined after a restart. The popup shows the failed step and the next retry time when available. Login failures, mismatches and missing site permissions require manual attention.

With access granted, the collector checks Gemini API free-tier limits hourly. A redirect to the AI Studio availability page preserves the previous observation and follows the temporary failure schedule. After the two short retries, Gemini limits and Ultra benefits retry hourly. A successful Ultra check restores its daily schedule.

The collector checks the Microsoft Sponsorships balance and OpenAI Platform Credit grants at installation and daily at 09:00 Shanghai time. Chrome catches up at startup. It verifies a single student subscription or a matching API project before and after reading a single available $100 or $200 grant. Ambiguous results fail closed. The extension cannot infer an available amount from a subscription price. The local host retains up to 90 observation dates and the last valid balance on failure. If Chrome stops running, Glance marks old observations overdue after 36 hours.

For Gemini, bind the project ID shown in the [Google AI Studio rate limits](https://aistudio.google.com/rate-limit?timeRange=last-1-day) URL. Keep that free-tier project selected. Click **授权并刷新** in the popup to grant access to `aistudio.google.com`. The collector checks the selected project's SHA-256 digest and the one-day free-tier view. It only expands the model list. It never needs an API key, sends a generation request or changes projects or billing. Until you grant access or if you revoke it, scheduled checks skip AI Studio and keep the last observation. Other sources still update the toolbar badge. Granting access in the popup starts a refresh immediately.

The private snapshot at `glance/private/gemini-api-free/free.browser.json` records per-model peaks and limits for RPM, TPM and RPD over the past day. A dash means the metric was unavailable. An unlimited denominator remains distinct. Tools and models with no free limits are excluded. These peaks cannot establish a current remaining balance. Temporary failures preserve the last valid observation. The host clears it on `account_mismatch` or `not_free`.

For Google AI Ultra, pipe only the 64 lowercase hexadecimal characters of the SHA-256 digest of the trimmed, lowercased sign-in email to `collector bind gemini-ultra-credit --apply`. Plain email addresses are rejected. In the popup, grant separate access to `me.developers.google.com`. This permission is independent of AI Studio. Skipping or revoking it pauses only this source.

The reader checks the account button and current $40 card on the [Google Developer Program benefits page](https://me.developers.google.com/benefits). It recognizes the Chinese layout including the mixed-language billing setup prompt. It never clicks, selects a billing account or applies credits. The private file `glance/private/gemini-ultra-credit/ultra.browser.json` includes the grant month, face value, expiry, application status and whether billing is available. It contains no spendable balance, email address or billing account ID. A mismatched account, expired or past-month card, or unverified form clears the old grant. Temporary connection failures preserve a current observation with a failure status.

The default runtime root is `~/.chatarch` (override with `CHATARCH_HOME`). The host, binding digests and extension live in `chatbrowser/collector`. The only Chrome registration is a Native Messaging manifest for this extension ID. Glance reads private snapshots at `glance/private/azure-student-credit/students.browser.json` and `glance/private/openai-api-credit/pro.browser.json`. Browser credentials and page contents stay in Chrome.

## Gemini usage in a separate Chrome profile

ChatBrowser 0.2.4 adds a dedicated read-only collector for one named Google AI row on the [Gemini usage page](https://gemini.google.com/usage). It has site access only to Gemini and no cookies permission. The first successful observation of both windows on the pre-bound account pairs that Chrome profile. The original subscription collector remains independent.

```text
chatbrowser collector gemini-web install
chatbrowser collector gemini-web install --apply
chatbrowser collector gemini-web bind google-ai-team --apply
chatbrowser collector gemini-web status --output json
```

Replace google-ai-team with the named Glance source ID. Pipe only the 64 lowercase hex characters of the SHA-256 digest of the trimmed lowercase sign-in email encoded as UTF-8 to bind. Load the unpacked directory printed by install in the intended Chrome profile. On upgrade, reinstall and reload this collector.

After successful pairing, set `account_sha256` to the same digest and `auto_update` to true in the private plan at `glance/private/google-ai/<id>.json` for ChatGlance 0.5.10 or newer. The native host writes the adjacent `<id>.browser.json` atomically with only a source and account check, status, timestamps, five-hour and weekly usage. Failures and account mismatches hide old readings. Local pairing state lives in `$CHATARCH_HOME/chatbrowser/gemini-web/`.

Keep this Chrome profile loaded and signed in. The collector checks every 30 minutes, catches up on startup and checks about a minute after earlier resets. Temporary failures retry after 5 minutes and again 15 minutes later. Use the popup to see the next scheduled check or refresh on demand. No model requests are made.

## Wake paired profiles on macOS

Chrome can suspend a profile after its last window closes. Check the final directory name of each paired profile on Chrome’s version page. Replace the examples with your actual directories. Either option can be used alone.

```text
chatbrowser collector wake --credits-profile "Profile 2" --gemini-profile "Profile 3"
chatbrowser collector wake --credits-profile "Profile 2" --gemini-profile "Profile 3" --apply --output json
```

Preview is the default. A LaunchAgent in the logged-in user session can run the --apply command once a minute with an absolute executable path and the same CHATARCH_HOME. Only paired, bound sources past their schedule and a 30-second grace period can request Chrome startup. This can start Chrome even if you quit it. The command passes no URL or debugging port and never copies a session. Chrome retains sign-in state and the collector owns its temporary windows. A requested result means a launch request was sent. Verify a fresh success timestamp using the corresponding status command. If no receipt arrives, the next request waits ten minutes, then backs off to hourly. This requires an awake Mac, a logged-in desktop session, an enabled collector and valid site sign-ins.
