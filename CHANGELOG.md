# Changelog

## 0.2.9 - 2026-12-29

- Add optional OpenAI grant checks in a dedicated Chrome profile. Sign in manually and verify the bound project before switching collection with `chatbrowser collector openai check --activate`.
- Keep the existing Chrome permissions, pairing and grant history. Exclude OpenAI from the paired collector while the dedicated profile is active and reject late writes from earlier requests. Use `chatbrowser collector openai disable` to return to the paired collector.

## 0.2.8 - 2026-12-29

- Extension 0.2.12 verifies the OpenAI project before and after reading the explicit empty USD grants view. Record the observation date without inventing a grant, amount or expiry. Keep earlier balances in history.
- Recognize a single unexpired, explicitly exhausted grant with zero remaining. Keep the last verified reading on missing, ambiguous or inactive rows.

## 0.2.7 - 2026-12-27

- Remove collector-created windows from both Chrome extensions. Use inactive tabs in existing normal windows only. Defer rendered sources until a window opens and preserve their original timestamps.
- Restrict macOS profile wake requests to direct Azure reads. Keep the Gemini profile option compatible without launching that profile.

## 0.2.6 - 2026-12-27

- Read Azure for Students balances directly in the paired extension worker. Validate the subscription, amounts and dates without executing portal scripts. Stop at login redirects and keep the last verified reading.

## 0.2.5 - 2026-12-26

- Add an opt-in macOS wake command for paired Chrome collectors. Request an existing profile only when local observation times are overdue. Throttle missed wake requests separately from successful collections.

## 0.2.4 - 2026-12-26

- Add a dedicated Gemini usage collector for a second Chrome profile, with independent pairing, account checks and 30-minute updates. The original collector keeps its existing permissions.

## 0.2.3 - 2026-12-26

- Extension 0.2.9 reads the AI Studio model switch through its visible associated label and recognizes the Google Developer Program billing setup notice without activating it.
- Refresh authorized Gemini API limits hourly. Retry interrupted Google readings with bounded backoff and show the next scheduled check in the popup.

## 0.2.2 - 2026-12-26

- Verify a single active $100 or $200 OpenAI grant against its own face value in the extension and native host.
- Extension 0.2.8 reports AI Studio availability redirects separately from parsing errors and retains the last verified quotas.

## 0.2.1 - 2026-12-16

- Handle sortable model tables and recover from windowless Chrome sessions or interrupted workers.
- Allow slow provider pages to finish loading before concluding that data cannot be validated.
- Schedule up to two retries for transient collection failures and show the failing step and retry time in the extension.
- Keep every verified balance tied to its provider and preserve the last successful timestamp on errors.

- Add an optional Google Developer Program benefits reader for monthly Google AI Ultra credits. It checks account digests and reads explicit application status without acting on the benefit.
- Extension 0.2.7 requests separate access to the benefits site and AI Studio from their respective popup buttons.
- Store only the current grant status and entitlement, excluding account names, IDs and balances. Clear ambiguous or obsolete grants.
- Add an opt-in Google AI Studio collector for project-level Gemini API free-tier peaks and limits.
- Keep the two existing required Chrome origins and pairing unchanged.
- Validate bounded model snapshots separately from monetary credits and clear observations for ineligible or mismatched projects.
- Reject long numeric identifiers and project ID fields in model names before sending or storing them.
- Skip AI Studio when permission is missing or revoked, preserving the last observation and other sources’ badge status.

## 0.2.0 - 2026-12-14 (local preview)

- Support the OpenAI Credit grants State column and localized US dollar amounts.
- Add the optional Chrome MV3 subscription collector and native host for Glance.
- Add `collector install`, `collector bind` and `collector status` for local deployments.
- Check Azure student and OpenAI project credits daily, retain verified balances on failure and show actionable status.

## 0.1.5 - 2026-08-21

### Added

- Add `chatbrowser --tree-brief` for command and description readback without parameter signatures.

### Changed

- Migrate the top-level Click tree readback to the shared ChatStyle runtime; `chatbrowser --tree` now includes parameter signatures by default.
- Require `chatstyle>=0.2.0,<0.3.0` and `chatenv>=0.2.10,<0.3.0`.
- Stop installing ChatUp as an unused hard dependency because its published releases require ChatStyle `<0.2.0`; `doctor` continues to report ChatUp when it is installed separately.
- Extend installed-package CI smokes to cover `chatbrowser --tree-brief`.

## 0.1.4 - 2026-08-12

### Changed

- Enable the MkDocs Material emoji renderer (`pymdownx.emoji` with Material `twemoji`/`to_svg`) for the bilingual public docs site.
- Derive Preview Docs public URLs from `mkdocs.yml` `site_url` instead of duplicating the domain path.
- Harden the tag-driven Trusted Publishing workflow with package-version, default-branch, and PyPI exact-version guards.
- Add CI smoke checks for installed `chatbrowser --version` and `chatbrowser --tree`.

## 0.1.3 - 2026-08-09

### Added

- Add a top-level `chatbrowser --tree` readback path that renders the registered browser runtime CLI tree.

### Changed

- Align bilingual CLI tree docs with the runtime-registered tree and explicitly keep unimplemented launch/extension commands out of the visible tree.

## 0.1.2

### Fixed

- Reject CDP URLs containing userinfo, query strings, fragments, paths, malformed ports, or out-of-range ports before registry persistence.
- Convert malformed registry JSON into clean CLI errors instead of Python tracebacks.
- Reject sensitive profile label keys such as token, password, cookie, account, API key, auth, login, and session.
- Honor `CHATBROWSER_REGISTRY_HOME` as a direct ChatBrowser metadata root override.
- Clarify `connect --cdp-url` help as localhost HTTP only.

## 0.1.1

### Added

- Add the first real ChatBrowser runtime metadata CLI: `doctor`, `backend`, `profile`, `connect`, `disconnect`, and `session`.
- Add importable backend discovery, profile registry, session registry, path, and doctor APIs.
- Add a non-sensitive ChatEnv schema for default backend and optional registry home.
- Add tests covering CLI tree, JSON output, task-local ChatArch home, profile/session registry behavior, and UTF-8 docs/readme files.

### Changed

- Make ChatBrowser depend on `chatup>=0.2.1,<0.3.0` while keeping setup/install responsibilities in ChatUp.
- Replace scaffold documentation with the real browser runtime/profile/session boundary and CLI tree.

## 0.1.0

### Added

- Publish the initial `ChatBrowser` package identity with stable PyPI project name, Python import module, `chatbrowser` CLI entry point, and ChatEnv discovery entry point.
