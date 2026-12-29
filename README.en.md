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
│   ├── openai
│   │   ├── check [--activate]
│   │   ├── disable
│   │   └── login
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

Both extensions use inactive tabs in existing non-incognito windows for rendered pages. The tabs may appear in the tab strip. With no such window, they defer the read until a normal window opens for that profile. They never create windows or count deferrals as successful checks. Reload each enabled extension after installing this update.

On a temporary failure the collector retries the affected source after 5 and 30 minutes. This short retry budget resets daily at 09:00 Shanghai time. Missed retries are combined after a restart. The popup shows the failed step and the next retry time when available. Login failures, mismatches and missing site permissions require manual attention.

With access granted, the collector checks Gemini API free-tier limits hourly. A redirect to the AI Studio availability page preserves the previous observation and follows the temporary failure schedule. After the two short retries, Gemini limits and Ultra benefits retry hourly. A successful Ultra check restores its daily schedule.

The collector checks the Microsoft Sponsorships balance and OpenAI Platform Credit grants at installation and daily at 09:00 Shanghai time. Chrome catches up at startup. For OpenAI it verifies the bound project before and after reading Credit grants. A single available $100 or $200 grant can have a zero balance. A lone, explicitly exhausted grant also requires zero remaining and a valid date range. When the USD page explicitly says “No credit grants found.” with no conflicting table or amount, the host records only `observed_on` and `no_grants: true`. This confirms an empty grant list without establishing the organization's paid balance. Missing rows and inactive grants alone cannot establish an empty list. The extension cannot infer an available amount from a subscription price. The local host retains up to 90 observation dates and the last valid balance on failure. If Chrome stops running, Glance marks old observations overdue after 36 hours.

For Gemini, bind the project ID shown in the [Google AI Studio rate limits](https://aistudio.google.com/rate-limit?timeRange=last-1-day) URL. Keep that free-tier project selected. Click **授权并刷新** in the popup to grant access to `aistudio.google.com`. The collector checks the selected project's SHA-256 digest and the one-day free-tier view. It only expands the model list. It never needs an API key, sends a generation request or changes projects or billing. Until you grant access or if you revoke it, scheduled checks skip AI Studio and keep the last observation. Other sources still update the toolbar badge. Granting access in the popup starts a refresh immediately.

The private snapshot at `glance/private/gemini-api-free/free.browser.json` records per-model peaks and limits for RPM, TPM and RPD over the past day. A dash means the metric was unavailable. An unlimited denominator remains distinct. Tools and models with no free limits are excluded. These peaks cannot establish a current remaining balance. Temporary failures preserve the last valid observation. The host clears it on `account_mismatch` or `not_free`.

For Google AI Ultra, pipe only the 64 lowercase hexadecimal characters of the SHA-256 digest of the trimmed, lowercased sign-in email to `collector bind gemini-ultra-credit --apply`. Plain email addresses are rejected. In the popup, grant separate access to `me.developers.google.com`. This permission is independent of AI Studio. Skipping or revoking it pauses only this source.

The reader checks the account button and current $40 card on the [Google Developer Program benefits page](https://me.developers.google.com/benefits). It recognizes the Chinese layout including the mixed-language billing setup prompt. It never clicks, selects a billing account or applies credits. The private file `glance/private/gemini-ultra-credit/ultra.browser.json` includes the grant month, face value, expiry, application status and whether billing is available. It contains no spendable balance, email address or billing account ID. A mismatched account, expired or past-month card, or unverified form clears the old grant. Temporary connection failures preserve a current observation with a failure status.

The default runtime root is `~/.chatarch` (override with `CHATARCH_HOME`). The host, binding digests and extension live in `chatbrowser/collector`. The only Chrome registration is a Native Messaging manifest for this extension ID. Glance reads private snapshots at `glance/private/azure-student-credit/students.browser.json` and `glance/private/openai-api-credit/pro.browser.json`. Browser credentials and page contents stay in Chrome.

## OpenAI grants in a dedicated Chrome profile

If you have already bound an OpenAI project, you can use a dedicated profile. Install Google Chrome locally and add the optional dependency to the Python environment used by the native host.

```bash
python -m pip install --upgrade 'ChatBrowser[isolated]'
chatbrowser collector openai login
```

Sign in to OpenAI Platform in the dedicated Chrome window. Select the organization containing the bound project, then close the window manually. Enter credentials only on the official site. The existing collector remains in charge at this point.

```bash
chatbrowser collector openai check
chatbrowser collector openai check --activate
```

If the status is `profile_busy`, quit only the dedicated Chrome instance. On macOS closing its last window might leave the app running.

Run `check` to verify the session, project and grants. Commands print JSON and unsuccessful checks return a nonzero exit code. A successful check with `--activate` transfers collection for this source to the dedicated profile. The native host rejects delayed results from the paired collector. The original binding, grant history and other subscriptions remain intact.

You can schedule `chatbrowser collector openai check` with your system scheduler. Playwright launches the installed Chrome headlessly with the session in `$CHATARCH_HOME/chatbrowser/openai-profile`. Your regular Chrome windows can remain closed. When the session expires, run `login` again, close the dedicated window after signing in and repeat the check. Use `chatbrowser collector openai disable` to return to the paired collector.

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

While a normal window is available, the paired extension checks every 30 minutes and about a minute after earlier resets. Temporary failures retry after 5 minutes and again 15 minutes later. Missed checks are combined when the profile has a window again. No model requests are made.

## Wake paired profiles on macOS

Only Azure can request a background startup. Verify the directory name on the Chrome version page of the paired profile. The optional `--gemini-profile` argument is retained for compatibility and never requests startup.

```text
chatbrowser collector wake --credits-profile "Profile 2"
chatbrowser collector wake --credits-profile "Profile 2" --apply --output json
```

Preview is the default. A LaunchAgent in the logged-in user session can run the `--apply` command once a minute with an absolute executable path and the same CHATARCH_HOME. A paired and bound Azure check overdue by 30 seconds may start Chrome in the background, even after quitting. No URL or debugging port is passed. Verify success with the receipt timestamp. Missing receipts back off for ten minutes and then an hour.
