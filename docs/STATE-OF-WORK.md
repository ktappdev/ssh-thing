# State of Work — Entry Point

**Read this first.** This is the living handoff document for the ssh-thing
repository. If you are picking the project up cold, this file tells you where
things stand.

Last updated: **2026-12-07**, at app version **1.1.38**, tag **v1.1.38**, with
one unreleased frontend change on top of the tag. The tip
of `main` is the state of work; take its hash from `git log -1` instead of
trusting a hash written here.

## Where you are in one paragraph

The desktop app shipped 1.1.33. Since then, three bodies of work landed, and a
fourth pass reviewed and hardened them. **One:** snippets are server-scoped and
connect on demand. **Two:** a Rust workspace now exists — `ssh-thing-core` holds
the shared model, storage, secrets, and SSH code, and `ssh-thing-cli` is a
working capability-limited CLI for LLMs. **Three:** the desktop app grew an
Automation panel that gates the CLI and installs it from GitHub Releases.
**Four:** the CLI was reviewed against its own spec and six defects were fixed — one timeout
clamp instead of two, a corrupt gate file that now refuses instead of reporting
a failed run, `update_available` that no longer lies about a machine with no
CLI installed, a checksum parser that accepts BSD format, a single read of
`servers.json` in `doctor`, and a new `doctor.runnable` field. The desktop
binary, the CLI binary, all tests, clippy, and formatting are green. **Five:**
the CLI was then run for real against the live data directory — read-only
commands only, no snippet executed — which caught a seventh defect (argument
errors exited 2 with an empty stdout, colliding with "ran and failed") and
proved `stamp_app_version` works, since `version` went from `app_version: null`
to `1.1.33` the moment the desktop app launched. **Six:** the beads issue tracker
was removed from the repository. **Seven (unreleased):** the copy-looking button
on each server card now copies an `ssh` command instead of duplicating the
server. What has **not** happened: no snippet has been
run through the CLI against a real server, and the installer has never
downloaded a real release asset, because no published release carries CLI
binaries yet.

## Documents in this repository, and what each is for

| File | Purpose | Status |
|---|---|---|
| `docs/STATE-OF-WORK.md` | **This file.** Current state, uncommitted work, open decisions, next steps. | Living |
| `docs/CLI-FOR-LLMS.md` | Product spec for the LLM CLI: goal, UX, security model, distribution, decisions. | Spec, **now implemented** — see the status header |
| `docs/CLI-KNOWLEDGE-BASE.md` | Engineering ground truth: coupling map, core layout, verified facts, and the implementation record. | Current |
| `FEATURE_SCOPED_SNIPPETS.md` | Implementation record for server-scoped snippets. | Current |
| `FEATURE_ACTIONS.md` | The original Actions design doc. Superseded by scoped snippets; Actions still exists. | Historical, see decision D1 |
| `AGENTS.md` | Repo-wide agent guidelines: build commands, release process, code style, docs map. | Current — **see trap #2** |

## Working tree state

Branch `main`, clean and level with `origin/main` after the copy-SSH commit. The
release tag `v1.1.38` points at `a0b2487`, the docs commit that follows the
`Release v1.1.38` commit `c5b2198`; the list grows as work lands, so
treat `git log` as the source of truth:

```text
HEAD     Copy an ssh command from a server card   <- this commit, unreleased
a0b2487  Record the v1.1.38 release in STATE-OF-WORK
c5b2198  Release v1.1.38
fe50e99  Give light mode a real light terminal
f8833fe  Record the v1.1.37 release in STATE-OF-WORK
9b958bd  Release v1.1.37
31092ea  Fix unreadable terminal in light mode
e0f9f25  Record the snippets filter release in STATE-OF-WORK
0e64c1d  Release v1.1.36
deeb597  Ignore the local videos scratch directory
e0b0092  Add a text filter to the snippets sidebar
```

`d2379ad` is the feature commit that introduced the shared core, the CLI, and
the Automation panel. It contains:

```text
 .github/workflows/release.yml         build-cli job + .sha256 assets
 AGENTS.md                             docs map, key files, CLI commands, release notes
 Cargo.toml / Cargo.lock               workspace members, workspace.package version
 frontend/index.html                   Automation menu item, modal, styles
 frontend/main.js                      automation wiring, upsert_secret key fix
 frontend/components/session-manager.js scoped-snippet auto-connect
 src-tauri/Cargo.toml                  ssh-thing-core path dep; keyring + toml dropped
 src-tauri/src/actions.rs              delegates exec + history to core
 src-tauri/src/lib.rs                  thin wrappers over core, new commands
 src-tauri/src/cli_manager.rs          installer + CLI status commands
 crates/ssh-thing-core/                6 modules, no tauri dependency
 crates/ssh-thing-cli/                 3 modules, binary "ssh-thing"
 frontend/components/automation-manager.js
 docs/CLI-FOR-LLMS.md, docs/CLI-KNOWLEDGE-BASE.md, docs/STATE-OF-WORK.md
 FEATURE_SCOPED_SNIPPETS.md
```

## Verification status

Run and passing on the current tree:

```bash
node --check frontend/main.js
node --check frontend/components/automation-manager.js
cargo fmt --all --check
cargo test --workspace                                # 99 passed, 0 failed
cargo clippy --workspace --all-targets -- -D warnings  # clean
cargo build -p tauri-app                              # links
cargo build --release -p ssh-thing-cli                # 3.99 MB binary
```

`crates/ssh-thing-cli/tests/cli.rs` runs the real binary against a fixture data
directory for 19 cases, with no network access: the automation gate refuses,
an unreadable `settings.json` refuses as `settings_unreadable`, unscoped
snippets refuse, cross-server requests refuse, a snippet whose server vanished
refuses, ambiguous and unknown selectors exit 1, `--dry-run` resolves without
connecting, both the timeout floor and ceiling are clamped and reported,
`doctor` never claims `runnable` with the gate off, `servers` output carries no
secret material, history records the run, and argument errors (unknown
subcommand, missing flag, invalid value) exit 1 with the JSON envelope instead
of clap's exit 2 and empty stdout.

Manually verified on top of that: a refused TCP connect is reported with the
full report attached, and an **unknown host key is refused while
`known_hosts.json` stays byte-identical** (checked against `github.com:22`).

Also checked by hand against the release binary with a fixture data directory:
`--timeout 1` reports `timeout_seconds: 5` with `timeout_clamped: true`;
`settings.json` containing `null` exits 3 with `settings_unreadable`; and
`doctor --human` prints `Runnable now: no` with the gate off while every other
check passes.

### Live run against the real data directory

The CLI was first executed against
`~/Library/Application Support/com.kentaylor.ssh-thing` on **2026-09-17**. A
read-only pass came first; then a snippet was scoped, the gate was turned on, and
real runs followed. At the start: 5 servers, 15 snippets, gate off, keychain
probe passing.

| Check | Observed |
|---|---|
| `version` | exit 0; `app_version` was `null` until the desktop app was launched, then `1.1.33` — first proof `stamp_app_version` works |
| `servers` / `--human` | exit 0; labels, snippet counts, `host_key_trusted: false` for all five |
| `snippets` | exit 0; `runnable: 0` of 15 initially, every one `not_scoped_to_a_server` |
| `snippets --server <nonsense>` | exit 1 `usage`, hint points at `ssh-thing servers` |
| any `run`, `--dry-run` included | exit 3 `automation_disabled` **before** resolving the snippet, so nothing connects |
| `history` | exit 0, empty |
| `doctor` | exit 0; `healthy: true`, `runnable: false` — the distinction `runnable` was added for |
| secret material on stdout | none: no `secret_id`, no `private_key`, no `password` |
| argument errors | **defect found** — clap exited 2 with empty stdout; fixed in `1eb5b00` |

Then the curation UI was exercised for the first time. Scoping `List` to
`server2` in a `npm run tauri dev` session was picked up immediately: `snippets`
reported `runnable: true`, `server_label: server2`, and `doctor` moved to
`1 runnable of 15 total`. Turning on *Allow external automation* in the same
panel took effect for the CLI with no restart. That is the whole chain — modal
select → `saveSnippet` → store → CLI read, and toggle → `settings.json` → gate —
now verified end to end.

### The first successful run (2026-09-17)

`List` (`ls`, scoped to `server2`): exit 0, `status: success`, `exit_code: 0`,
5645 ms for connect + auth + exec + disconnect, output bounded and clean.

```text
AGENTS.md
apps
cicd-thing-ecosystem.config.js
ecosystem.config.js
go
howi-updated-node.txt
logs
lyricut-cli
sample
setup.sh
snap
```

No ANSI escapes, no prompt echo, no pager artifacts — the argument for
`exec_command(.., pty: None, ..)` holding up on a real host. `history` recorded
`dry_run` then `success`, the second with output, neither with credential
material.

Guardrails against the same live data, all refusing without executing:

| Case | Observed |
|---|---|
| `--server Server1` on a `server2` snippet | exit 3 `scope_mismatch`, naming both servers |
| redundant correct `--server server2` | accepted, `ok: true` |
| gate off, before the toggle | exit 3 `automation_disabled`, no connection |
| `--snippet List` with a `list` duplicate present | exit 1 `usage`, ambiguous, lists both ids |

### Failure handling checked live (2026-09-17)

Every failure below reports a specific `error.code`, a plain-language
`error.hint`, and the full report in `data`, and every one is written to
`cli-history.json` rather than swallowed:

| Failure | Live result |
|---|---|
| Command fails (`ls /missing`) | exit 2, `command_failed`, `exit_code: 2`, stderr captured in `data.output` |
| Command outlives its timeout (`sleep 12`, `--timeout 5`) | exit 2, `command_timed_out`, `exit_code: null`, empty output, hint names the missing PTY |
| Host refuses the connection (`127.0.0.1:1`) | exit 2, `unreachable` — "may be down, paused, suspended, or still booting… Nothing was executed." |
| Hostname will not resolve | exit 2, `dns_failed`, hint points at the saved address |
| Host never answers (unroutable address, 5s timeout) | exit 2, `connect_timeout` |

Two surprises worth keeping:

- **No macOS keychain prompt appeared.** The CLI is a different binary from the
  app that stored server2's password, and it read the secret silently from a
  normal logged-in terminal. Earlier notes predicted a prompt; that was wrong
  for this machine. Treat silence as normal here, a prompt as possible elsewhere.
- **`--snippet List` failed while `snippets` showed `List` as runnable.** Name
  matching is case-insensitive only (`resolve_snippet`), so `List` and the
  duplicate `list` collide and the run exits 1 as ambiguous. That is what the
  spec says to do and the hint is good, but an agent reading `snippets` output
  will trip on it. **Candidate change:** try an exact name match before falling
  back to the case-insensitive scan. Not made.

**Not verified — the honest gaps:**

- One command has been run through the CLI (`ls`), on one server, over a key whose
  host key was already approved from desktop use. Not yet seen live: an
  **authentication failure**, a **host key mismatch**, a **missing credential**,
  and an unknown host key reached through the CLI (that path is only proven
  against `github.com:22`).
- **Install CLI has never been pressed**, and the installer has never downloaded a
  real asset: no release carries CLI binaries yet. Until a release does, the 404
  now explains itself and suggests building from source.

## File upload (desktop only)

File upload landed as a desktop feature. It reuses the connection that is
already open: a second SSH channel is opened and switched to the `sftp`
subsystem, so nothing re-authenticates and the PTY channel keeps running.

| Piece | Where |
|---|---|
| SFTP engine (subsystem handshake, streaming write, path rules) | `crates/ssh-thing-core/src/sftp.rs` |
| `pick_upload_files` + `upload_files` commands | `src-tauri/src/transfer.rs` |
| Upload modal, progress bar, drag-and-drop | `frontend/components/transfer-manager.js` |
| Header button visibility | `updateHeaderButtons` in `frontend/components/session-manager.js` |

Design notes worth keeping:

- **`russh-sftp` adds no packages.** Version 2.1.1 was already in `Cargo.lock`
  as a transitive dependency of `russh` 0.46; it is now a direct dependency of
  `ssh-thing-core` only, and the lockfile gained exactly one edge.
- **The subsystem ack is awaited.** `russh`'s `request_subsystem` only sends the
  request and never looks at the reply, so a server without SFTP would hang
  forever. `open_sftp` waits for `Success`/`Failure` under a 10-second bound and
  returns a specific message on timeout.
- **The session lock covers the handshake only.** `state.sessions` is held for
  channel-open plus ack, then released before any bytes move, so typing in the
  terminal stays responsive during a large transfer. `send_input` and `resize`
  use `state.shells` and never contend with it.
- **Per-file failures are not batch failures.** A missing local file, a dropped
  directory, an oversize file, or a write error becomes one `failed` entry; the
  rest of the batch continues. Only session-level problems fail the whole call.
- **Overwrite is opt-in and race-safe.** With overwrite off the remote file is
  opened with `EXCLUDE`, so a file that appears between the existence check and
  the open is still never silently replaced.
- **The CLI was deliberately left alone.** There is no `ssh-thing upload`; the
  no-write capability boundary in `docs/CLI-FOR-LLMS.md` still holds, and the
  19-case CLI integration suite is unchanged.

**Verified:** `cargo fmt --all --check`, `cargo test --workspace` (116 passing,
including 14 new `sftp` unit tests and 3 wire-contract tests that pin the
camelCase JSON keys the frontend reads), `cargo clippy --workspace --all-targets
-- -D warnings`, `cargo build -p tauri-app`, and
`cargo build --release -p ssh-thing-cli` with `ssh-thing version` still
reporting `data_schema_version: 1` and no new subcommand.

**Not verified — needs a real SSH host:** no transfer has been run against a
live server. Specifically unseen: a byte-identical binary upload, overwrite
on/off behaviour, a destination directory that does not exist, a
**server with no SFTP subsystem** (the highest-value case), progress on a
~100 MB file, drag-and-drop from Finder, and terminal responsiveness during a
large upload.

**This shipped untested.** `v1.1.35` (commit `10b9449`) is the first release
that carries upload, cut deliberately without a live-host run. Treat the first
real-world upload as the actual acceptance test: if the SFTP path is broken,
the symptom will be visible to users before it is visible here.

**Known limitations, accepted for v1:** no download, no folder/recursive
upload, no mid-transfer cancel, and no permission/mtime preservation — the
server applies its own defaults, and a transfer cut mid-file leaves a partial
file behind with no cleanup pass.

## Snippets sidebar filter (1.1.36)

The snippets sidebar gained a text filter, mirroring the hosts filter exactly:
the input auto-appears at six or more snippets, matching is a lowercase
substring over name, command, description, and the server label (so typing a
server nickname filters to that server's snippets), and an empty result shows a
"No matches" state. Frontend-only: the input row above `#snippet-list` in
`frontend/index.html`, plus `snippetFilterTerm` state, the filtering step in
`renderSnippetList()`, and the input listener in `frontend/main.js`. No Rust,
CLI, or storage changes.

- The slide-over panel picks the filter up for free: it clones `#snippet-list`'s
  innerHTML on open, so it shows the filtered list. The input itself lives
  outside the cloned container and stays sidebar-only, like the hosts filter.
- Gates were green before release (`node --check` ×2, `cargo fmt --all --check`,
  `cargo test --workspace`, `cargo clippy -D warnings`), and both local DMGs
  built and landed in `release-builds/`.
- **Not verified in a live app run** — the filter has not been exercised by hand
  in `npm run tauri dev`. First real use is the acceptance test.
- Process note: every subagent dispatch this session (designer ×2, reviewer ×1)
  failed with a provider auth error before starting, so the change was
  implemented and reviewed inline against the hosts-filter pattern.
- Release hygiene: `videos/` (an unrelated local promo-video scratch directory)
  was gitignored because it tripped `release-tag.sh`'s clean-tree check. The
  local `update-homebrew.sh` 404 during the release was the documented transient;
  the workflow's `update-homebrew` job updated the cask to 1.1.36.

## Light-mode terminal contrast

Switching the app to light mode left the terminal unreadable — near-white shell
output on a near-white surface. The cause was a **state desync, not a colour
choice**. `initTheme()` added `terminal-transparent` to `<body>` in dark mode,
and CSS uses that class to drop the terminal's own dark surface so the app
gradient shows through:

```css
.terminal-transparent .terminal-surface,
.terminal-transparent #terminal-container { background: transparent !important; }
```

The theme toggle flipped the `dark` class on `<html>` but never removed that
body class, so in light mode the terminal went transparent over the light app
gradient while the foreground stayed light (`#e6e9ef`). xterm's own
`theme.background` is irrelevant here: the repo CSS forces `.xterm` and
`.xterm-viewport` transparent, so the container background is the only thing
painting the terminal.

The first fix (shipped in **v1.1.37**) closed the white-on-white hole by keeping
the terminal dark in **both** themes — `--terminal-bg` was `#0f111a` in both
`:root` and `.dark`. That made light mode *readable* but it was still the wrong
look: the user asked for a light terminal in light mode, the way the rest of the
UI follows the theme. The terminal now follows the app theme properly:

- `frontend/index.html` — `--terminal-bg` is `#ffffff` in `:root` and stays
  `#0f111a` in `.dark`. The dark vignette on `#terminal-container` moved into a
  `.dark #terminal-container` rule; light mode gets a soft shadow instead, so
  the white terminal is not ringed in black.
- `frontend/main.js` — `getTerminalTheme()` now returns two real themes. Light
  mode: `#ffffff` surface, `#1c1f26` foreground, blue cursor, blue-tinted
  selection. Dark mode is **unchanged** — same surface, foreground, cursor, and
  xterm's own default ANSI palette, which already suits a dark background.
- Light mode gets an explicit ANSI palette (`LIGHT_TERMINAL_COLORS`). The xterm
  defaults are built for dark backgrounds: yellow, cyan, and ANSI "white" text
  wash out on white, and ANSI 37 output is common in shell output. The light
  palette maps ANSI 7 to dark slate and ANSI 15 to near-black, so ordinary
  output stays readable.

Glass remains a **dark-mode-only** backdrop: the terminal background goes
transparent so the app gradient shows through, and the light-mode gradient is
too light to read reliably against. In light mode the terminal is always the
solid white surface. The preference is kept rather than consumed, so a light →
dark switch restores glass (it used to be reset by any light-mode click). The
header item is dimmed via `aria-disabled`, its subtitle reads "Glass is
available in dark mode", and clicking it in light mode raises a toast instead of
doing nothing silently.

- `frontend/main.js` — added `isDarkTheme()` and `applyTerminalSurface()`. Both
  `initTheme()` and `toggleTheme()` re-derive the `terminal-transparent` body
  class from (theme, glass preference) instead of setting it once at startup.
  `toggleTheme()` also re-syncs the header menu item, which used to go stale.
- `frontend/index.html` — `id` on the menu subtitle, plus the dimmed style for
  `aria-disabled` menu items.

Verified in a browser harness (a scratch copy of `frontend/` with a stubbed
Tauri bridge, locally vendored xterm assets, and injected ANSI-colored shell
output): light mode → white terminal with dark text, green prompt, and every
ANSI color readable; dark mode → unchanged, same as before. Gates: `node
--check` on both changed files. No Rust, CLI, or storage changes.

## Release v1.1.37 (2026-10-30)

Shipped the light-mode terminal fix. The release ran end to end and was
verified from the **published** artifacts, not from the local build:

| Step | Result |
|---|---|
| Version bump | `1.1.36` → `1.1.37` via `scripts/release-tag.sh` — `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock`, `src-tauri/tauri.conf.json` |
| Local build gate | `npm run build:release` — both DMGs built **before** the tag was pushed: `release-builds/SSH.THING_1.1.37_{x64,aarch64}.dmg` |
| Push | commit `9b958bd` + tag `v1.1.37` → `origin/main` and the remote tag |
| Workflow | Release run `41013197426` — all 9 jobs green: validate-tag, 4 desktop builds, 3 CLI builds, Homebrew cask |
| Assets | 12 published, none stale — 2 macOS DMGs, AppImage, deb, msi, exe, and 3 CLI binaries each with a `.sha256` |
| Homebrew | cask at `1.1.37`; both cask SHA256s match the published asset digests exactly |
| Local install | `/Applications/SSH THING.app` replaced 1.1.35 → 1.1.37 from the published DMG, quarantine stripped, app launched and running |

The CLI asset was verified by checksum and then executed:
`ssh-thing_1.1.37_macos-aarch64` → `shasum -a 256 -c` OK, and `version` reports
`cli_version: 1.1.37` **and** `app_version: 1.1.37`. The app_version comes from
the stamp the freshly installed app wrote into the data directory, so the new
build is provably the one running.

**Process notes worth keeping:**

- The install used `ditto` into `/Applications` rather than
  `scripts/install-latest-macos.sh`, because that script needs `sudo` for its
  `rm` / `ditto` / `xattr` steps and this machine has no passwordless sudo. The
  user is in the `admin` group and `/Applications` is group-writable, so the
  replacement works without it. **The script still assumes sudo** — worth
  revisiting if it is ever run unattended.
- The previous app was moved to the trash, not deleted, so 1.1.35 is
  recoverable.
- `git fetch --tags origin` fails on this repository: a remote `0.1.1` tag
  clashes with a different local `0.1.1`. Use `git ls-remote --tags origin` to
  check remote tags instead.
- `gh` is not installed on this machine; release and workflow state was read
  from the public GitHub REST API with `curl`.

## Release v1.1.38 (2026-10-30)

Shipped the real light terminal: light mode now has a **white terminal surface
with dark text**, instead of the dark terminal v1.1.37 shipped. Same release
flow as v1.1.37, verified from the published artifacts:

| Step | Result |
|---|---|
| Gates (before tagging) | `node --check` ×2, `cargo fmt --all --check`, `cargo test --workspace` (all suites green), `cargo clippy --workspace --all-targets -- -D warnings` |
| Version bump | `1.1.37` → `1.1.38` via `scripts/release-tag.sh` |
| Local build gate | `npm run build:release` — both DMGs built **before** the tag was pushed: `release-builds/SSH.THING_1.1.38_{x64,aarch64}.dmg` |
| Push | commit `c5b2198` + tag `v1.1.38` → `origin/main` and the remote tag |
| Workflow | Release run `41055054103` — all 9 jobs green, including the Homebrew cask |
| Assets | 12 published, none missing, none stale — 2 macOS DMGs, AppImage, deb, msi, exe, and 3 CLI binaries each with a `.sha256` |
| Homebrew | cask at `1.1.38`; both cask SHA256s match the published asset digests exactly |
| Local install | `/Applications/SSH THING.app` replaced with 1.1.38 from the published DMG, quarantine stripped, app launched and running |

The published CLI asset was checksum-verified and executed:
`ssh-thing_1.1.38_macos-aarch64` → `shasum -a 256 -c` OK, and `version` reports
`cli_version: 1.1.38` and `app_version: 1.1.38`. The app_version is the stamp
written by the running app, so the new build is provably live.

**One oddity worth recording:** the installed app already read `1.1.38` *before*
the replacement step, and the app has **no auto-updater** (no updater plugin, no
updater code in `src-tauri/` or the core crate). So that copy was put there by
hand, not by the app updating itself. The replacement was still done from the
published DMG, so the installed bundle is now byte-for-byte the released
artifact — but if you installed it yourself, that is where it came from.

## Copy SSH command from a server card (unreleased)

The first toolbar button on every server card looked like a copy button (two
overlapping squares) but called `duplicate_server` — it cloned the server *and*
re-keyed its secret in the keychain under a new id. The operator saw no use for
it and asked for it to copy a terminal-ready `ssh` line instead. It now does.

| Piece | Where |
|---|---|
| `buildSshCommand(server)` — pure string builder, exported | `frontend/components/server-list.js` |
| `writeClipboard(text)` — Clipboard API, `execCommand` fallback | `frontend/main.js` |
| `copySshCommand(serverOrId)` — resolve, copy, toast | `frontend/main.js` |
| Propagation through `renderServerList` / `refreshSlideOverContent` | `onCopySsh` prop, both call sites |

Output shape, verified by running the module under node:

```text
port 22        ssh ken@example.com
port 2222      ssh -p 2222 ken@example.com
```

- **No credential material is in the string.** `buildSshCommand` reads only
  `user`, `host`, and `port`. It never touches `server.auth`, so a password or
  private-key server produces the same plain line — a key-based server just
  works because `ssh` finds the key itself.
- **No new dependency.** `navigator.clipboard.writeText` first; on throw, a
  detached offscreen textarea plus `document.execCommand("copy")`. The Tauri
  clipboard plugin was rejected (new dep, new capability, Rust 1.94 floor) and
  no `arboard` command was added, both disproportionate for one string.
- **Duplicate is orphaned, not deleted.** `duplicateServer()` in `main.js` and
  the `duplicate_server` command in `src-tauri/src/lib.rs` are intact but no
  longer reachable from the UI; a comment says so. Adding an entry point for it
  is a separate decision (see open decision D8).
- The slide-over panel closes only after the copy resolves, so a failure alert
  is not swallowed by a closing panel.

**Verified:** `node --check` on both changed files, `buildSshCommand` through
node ESM for default port, non-default port, and a string `port`; the
`writeClipboard` branch logic exercised in node against a stubbed
`document`/`navigator` (API success, API throw + `execCommand` true, API throw +
`execCommand` false, API throw + `execCommand` throw — textarea removed in every
path). `cargo fmt --all --check` green; no Rust touched.

**Not verified:** the copy has never been clicked inside a real webview. If
WKWebView refuses both paths the operator sees the `Copy Failed` alert and the
fix is an `arboard`-backed `#[tauri::command]`. Treat the first manual click on
a built app as the acceptance test. Both `.dmg`s were **not** rebuilt for this
change — it is frontend-only and unreleased.

## Open decisions

| # | Decision | Status |
|---|---|---|
| **D1** | Does Actions get removed? | **Open.** Scoped snippets do what Actions were built for, and the CLI now covers the "capture output" case. Actions still exists, untouched and deprecated in docs. Removing it is a sizeable, separately reviewable change. |
| **D2** | Headless keyring fallback | **Decided:** environment override only. `SSH_THING_SECRET_<SANITIZED_SECRET_ID>` is checked before the keychain; blank values are ignored. No plaintext file store. `doctor` prints the variable name for every server. |
| **D3** | CLI install target + PATH policy | **Decided:** `~/.local/bin` only. No elevation, no system-wide install. The app prints an `export PATH=...` hint and never edits shell rc files. |
| **D4** | `run` flag shape | **Decided:** `--snippet` is required and carries the capability; `--server` is optional but must match the snippet's own scope, otherwise the run is refused. |
| **D5** | Destructive-snippet approval | **Decided for v1:** no per-snippet approval. The single `allow_external_automation` toggle is the gate. Revisit if it is ever turned on in practice. |
| **D6** | R2 vs GitHub Releases | **Decided:** GitHub Releases, with published `.sha256` files. |
| **D7** | Keep the Homebrew cask gated on the CLI build? | **Decided:** yes. `update-homebrew` still needs `[build, build-cli]`. A CLI build failure delays the cask but can never publish a partial release; the DMGs and the GitHub Release are unaffected. |
| **D8** | Does server duplicate survive now that the card button copies? | **Open.** The `duplicate_server` command and `duplicateServer()` remain, unreachable from the UI, kept so the feature is not deleted by accident. Either give it a real entry point (card menu, or a copy of the "Add" flow seeded from an existing server) or delete the command and the JS together. Do not leave it orphaned across a release. |

## Action items (not decisions)

1. **⚠️ Rotate the `server2` credential.** During earlier keychain research a
   `security find-generic-password ... -g` invocation printed a live password
   into a session transcript. The value is deliberately not recorded in these
   docs. Rotate it.
2. **Traps in this environment:**
   - `release-builds/` still holds **1.1.32, 1.1.35, and 1.1.37** DMGs alongside
     the current **1.1.38** pair. The directory is gitignored, so the stale files
     never reach a release, but they make "which build is current?" ambiguous —
     read the version in the file name.
   - `docs/PRD-Automatic-Updates.md` and `docs/feature-research-roadmap-2026-03-06.md`
     predate this work and were not reviewed here.
3. `src-tauri` has no `version` key, so `env!("CARGO_PKG_VERSION")` there is
   `0.0.0`. Always take the version from `ssh_thing_core::VERSION`.

## Next steps, in recommended order

1. **The first end-to-end run is done** — see the sections above. What remains to
   exercise by hand is failure quality, not plumbing: point a snippet at a host
   with a wrong password to see `auth_failed`, and at a host whose key changed to
   see `host_key_mismatch`. Everything else on that path is verified.
2. **Delete the duplicate `list` snippet** (or scope it). Two snippets differing
   only by case make `--snippet <name>` ambiguous, which is correct but annoying.
3. **Releases now carry CLI assets.** v1.1.36 and v1.1.37 both published the
   three `ssh-thing_<version>_<platform>` binaries with `.sha256` files, and
   the cask is updated by CI after every release. What is still untested is
   `install_cli` **on this machine** — the CLI is not installed here
   (`~/.local/bin/ssh-thing` does not exist), so the in-app installer has never
   been pressed end to end.
4. **Then decide D1** and, if Actions goes, remove it in its own commit.

## Things a fresh agent must not assume

- **The installed app is now current.** `/Applications/SSH THING.app` is the
  released **1.1.38**, installed from the published DMG on 2026-10-30. It is
  the same code as `main`, so `npm run tauri dev` is only needed for
  unreleased work. Note that a dev build and the installed app **share one
  data directory and one keychain service**, so a dev session can rewrite
  snippets the installed app wrote.
- The **CLI is not installed** on this machine even though every release ships
  one: `cli_status` reports **not installed**, and `install_cli` will now
  succeed instead of 404ing because the release assets exist.
- Snippets are server-scoped in every release since 1.1.34. In the live data
  directory exactly one snippet is scoped (`List` → `server2`), so it is the only
  CLI-runnable snippet: `doctor` reports `1 runnable of 15 total`. The live data
  also holds a second, unscoped `list` snippet that looks like a duplicate.
- `allow_external_automation` defaults to false. The CLI can list things but
  refuses every run until the toggle is flipped in the desktop app.
- The CLI has no write path: it cannot scope a snippet, create a server, or flip
  the gate. Hand-editing `snippets.json` / `settings.json` works but bypasses the
  UI that is supposed to be the curation surface.
- Do not run `release-tag.sh --allow-dirty` to work around uncommitted files;
  `AGENTS.md` explicitly calls that wrong.
- The terminal **follows the app theme**: white surface with dark text in light
  mode, dark surface with light text in dark mode. Do not "fix" the light
  terminal by keeping it dark — that was the v1.1.37 behaviour, it was readable
  but wrong, and the user rejected it. Glass (the transparent variant) is a
  dark-mode-only effect because it relies on the dark app gradient behind the
  terminal; in light mode the terminal is always the solid white surface.
