# Release, update and compatibility

Status: approved design (1 October 2026), implemented in the stages of the
[distribution track](../ROADMAP.md#distribution-channels-cicd-updates-and-compatibility).
Until a stage is marked done there, this document describes the target, not
current behavior. Publishing stays in **canary mode**: every channel is built
and tested, only the `canary` npm dist-tag is written, and turning a channel on
is a repository setting, not new work.

Maia is a foundation other people run on their machines and servers, next to
their own work. A release that breaks an existing install is the worst outcome,
worse than shipping later. The rules below come from what reliable projects do
(Hermes Agent's upgrade-from-released-versions suite, Tool3's channel and
daemon-update design, Kubernetes' skew policy, MCP and LSP capability
negotiation) and from what broke users elsewhere (Othertool4 releases that waived
their own gates, renamed packages and daemons without shims, and rejected
existing state after a hardening change).

## Principles

1. **Build once, ship the same bytes.** CI builds each artifact once, tests that
   exact tarball, and publishes it unchanged; the release records its digest. A
   published version is never replaced; a fix is a new version.
2. **Test what users install.** Every candidate is installed from its tarball
   into a clean prefix on macOS and Linux, and upgraded from the newest, the
   oldest supported and one middle published version with seeded state. The
   running Node, not the installed files, must report the new version.
3. **No waivers.** A missing, skipped or failed required gate means the build
   can only ship to a pre-release channel. Nobody can force a stable release.
4. **Stable is promoted, never built.** Stable is a soaked `next` build, which
   is a soaked nightly build. Promotion moves a dist-tag to an existing,
   already-tested version.
5. **Old and new talk or refuse clearly.** Every connection starts with a
   version handshake. A mismatch fails before any operation, names which side
   is behind and prints the exact command that fixes it.
6. **State only moves forward, safely.** Every migration is forward-only, takes
   a verified backup first and writes a receipt. An older binary refuses newer
   state; a rollback restores the backup.
7. **One owner per daemon.** One installer owns one service label per profile.
   An update that changes code always restarts that service and then checks the
   version that actually runs.
8. **Renames keep working.** A renamed command, flag, config key or operation
   keeps an alias and a warning for at least 90 days, recorded with a
   `removeAfter` date that CI enforces. New names are reserved before use.

## Versions and channels

All public packages (`@maiaos/protocol`, `telemetry`, `sdk`, `agent`, `node`,
`cli`, the platform packages below) and the desktop app share **one version**.
The repository holds the base version in `version.txt`; CI derives every
pre-release version from it and never commits those.

| Channel | Version                    | npm dist-tag | Built from                                                 | Who uses it                 |
| ------- | -------------------------- | ------------ | ---------------------------------------------------------- | --------------------------- |
| stable  | `0.4.0`                    | `latest`     | promotion of a `next` build after its soak                 | everyone by default         |
| next    | `0.4.0-rc.N`               | `next`       | promotion of a nightly build                               | early adopters              |
| nightly | `0.4.0-nightly.YYYYMMDD.N` | `nightly`    | `main`, on a schedule, when `main` changed and CI is green | the team and opted-in users |
| canary  | `0.4.0-canary.N`           | `canary`     | any green `main` commit, on demand                         | development only            |

- The channel is always derived from the version suffix. Pre-release versions
  use the **next** minor, so a nightly never sorts below the stable release it
  leads to. The commit identity lives in build metadata, not in the version.
- Nightly runs at most every 6 hours and only when `main` has new commits with
  a green CI run on that exact commit.
- Soak before promotion: nightly → next after 24 hours without a regression
  report; next → stable after 7 days. Stable releases at most once a week.
- A bad release is never unpublished: deprecate the version, move the dist-tag
  back to the previous good version, ship a fix as a new version.

### Automatic versions and tags

Commits on `main` follow Conventional Commits, which the repository already
requires. The release workflow computes the next base version from the commits
since the last stable tag: `feat` raises the minor and `fix` the patch, and a
`!` or `BREAKING CHANGE` raises the minor while the major is 0 (the major after
1.0). It writes the changelog section from the same commits, tags the release
(`v0.4.0-nightly.20261001.1`), creates the GitHub release with the artifacts
and digests, and links the evidence of every gate.

## CI/CD

**Pull requests and pushes to `main`** must stay fast: the target is under 10
minutes for a typical change.

- Install from the frozen lockfile with the pnpm store and the Turborepo cache
  restored from the GitHub Actions cache (no hosted remote cache).
- Pull requests run only the affected packages (`turbo --affected`); pushes to
  `main` run everything once and seed the cache.
- Independent jobs run in parallel: format, lint and typecheck; unit tests,
  sharded; builds; and the native process-host checks on a macOS and a Linux
  runner (Linux runs `testing/run-linux-host-checks.sh`: hardened build, GCC
  static analyzer, fuzzing and every lifecycle scenario under
  AddressSanitizer, UndefinedBehaviorSanitizer and LeakSanitizer).
- Actions are pinned to commit SHAs; new dependency versions wait 7 days
  (except the Claude Agent SDK family).

**Release pipeline** (one workflow, every channel):

1. Resolve the exact commit and require a green `main` CI run on it.
2. Build once per platform: `darwin-arm64` on macOS and `linux-x64` on Linux,
   each with its own native process host. Pack every package to a tarball and
   record its digest.
3. Test the tarballs, not the workspace: a clean install and an
   upgrade-from-published-versions run on macOS and Linux (install, start the
   Node as a service, handshake, run a worker on a fixture, drain, update,
   check the running version, roll back).
4. Publish the exact tarballs to the channel's dist-tag with trusted publishing
   (OIDC, no stored tokens). Stable additionally needs a human approval.
5. Verify the registry serves the same integrity, then create the tag, the
   GitHub release and the changelog.

**Platform packages.** The Node embeds the digest of its native helper at
build time, so each platform gets its own package (`@maiaos/node-darwin-arm64`,
`@maiaos/node-linux-x64`) holding the Node bundle and helper built together.
`@maiaos/node` and `@maiaos/cli` depend on them as optional dependencies and
select the one for the running OS, as esbuild does.

## One home: `~/.maia`

Everything Maia keeps for a user lives in one directory, `~/.maia` (or
`MAIA_HOME`), on every OS: installed versions, settings, accounts, each Node's
state and its sockets. A project keeps its versioned intent in its own
`.maia/` folder. Today the Node splits its files across `~/.maia`, the OS state
directory (`~/Library/Application Support/Maia` or `$XDG_STATE_HOME/maia`) and
the runtime directory; RL3 moves them into the layout below. The layout follows
Tool3 (`~/tool5runtime/versions/<version>`, services pinned to an exact
version, a database snapshot before each migration) and Codex
(`~/.codex/.../releases/<version>` with a `current` link swapped atomically).

```text
~/.maia/                       mode 0700, on a local disk (SQLite WAL needs one)
  layout.json                  layout version; migrations run step by step
  config.toml                  user settings: channel, update policy
  auth.json                    accounts and provider keys, 0600, shared by profiles
  bin/maia                     the command on PATH; runs `current`
  current -> versions/<v>      the version new commands use
  versions/<v>/                one immutable install per version, marked complete
  versions/.staging-*/         download and verify here, then rename into place
  runtime/node-<v>/            the pinned Node.js runtime, shared by versions
  profiles/<name>/             one per Node profile (`default`, `linux-test`, ...)
    node.json                  this Node's active, previous and pending version
    state/                     database, plus backups/<update-id>/ before migrations
    observability/             logs and events
    agent/                     the agent home (today `MAIA_AGENT_HOME`)
  run/<hash>/                  sockets, instance lock, connection descriptor, token
  cache/                       safe to delete (CACHEDIR.TAG)

<project>/.maia/               versioned intent: rules, Skills, routines (committed)
```

- **Versions live inside the home.** Installing, updating and rolling back are
  directory operations in one place; removing Maia is removing `~/.maia`. A
  development or test install is another version and another profile in the
  same home, not a second home such as `~/.maia-dev`. Isolated automated tests
  still point `MAIA_HOME` at a temporary directory.
- **A service runs an exact version.** The LaunchAgent or systemd unit names
  `versions/<v>/bin/maia node serve --profile <name>`, never `current`, so a
  CLI update never changes a running Node's version behind its back. Only
  `maia update` moves a Node, through the steps under [Updates](#updates).
- **Retention.** Keep `current`, every profile's active, previous and pending
  versions, and any version a live process runs; remove the rest after a
  successful update, under the install lock. A Node.js runtime goes when no
  kept version uses it.
- **Sockets.** `run/<hash>/` holds the sockets while their paths fit the
  100-byte limit; a longer `MAIA_HOME` falls back to `$TMPDIR/maia-<uid>/<hash>`.
  A stale socket is removed only while holding the instance lock.
- **Project and user scope.** Settings in `<project>/.maia/` apply to that
  project and win over `~/.maia/config.toml`. A project `.maia/` never holds
  secrets, runtime state or installs. The home directory itself is never
  treated as a project, so `~/.maia` is always the user home.
- **Migration from the split layout** (automatic, on the first start of a
  version that knows the new layout, with no Node running): take the install
  lock and each profile's instance lock; copy each profile's database with a
  WAL checkpoint and `VACUUM INTO`, check its integrity, copy its observability
  files, write a receipt; rename the old directories to `*.migrated-<time>`
  instead of deleting them; write `layout.json` last. If both layouts hold live
  data, stop and report it rather than choosing one.

## Install

One command, identical on macOS and Linux, run locally or over SSH:

```text
maia-install [--channel stable|next|nightly|canary] [--version <exact>]
```

It installs a private, pinned Node.js runtime and the requested Maia version
into `~/.maia/versions/<version>/` (nothing global, no `sudo`), verifies npm
integrity and registry signatures, points `~/.maia/current` at it, links
`~/.local/bin/maia` to `~/.maia/bin/maia` and registers the Node as a user
service pinned to that version: a LaunchAgent on macOS, a systemd user unit on
Linux (`Delegate=yes`, `DelegateSubgroup=node`, lingering enabled; Linux 6.12
or later for worker confinement). It ends with `maia status`. Running it again
is a no-op or an update.
`maia remote install <host>` runs the same installer over SSH.

## Updates

- **Check.** The Node checks its channel's dist-tag once a day with jitter,
  caches the answer and reports it in `node.status`; offline checks stay
  silent. The CLI prints a one-line notice from that cache in interactive
  terminals only. `MAIA_NO_UPDATE_NOTIFIER=1` turns the notice off.
- **Policy.** Per install: `auto`, `notify` (default) or `off`, plus the
  channel. It lives in Node runtime configuration, and changing it goes through
  preview, confirmation and a receipt. `auto` applies only when no Session is
  running; stable updates wait 3 days after release.
- **Apply** (`maia update [--channel] [--version] [--yes]`):
  1. Install the target side by side in `~/.maia/versions/<version>/` and verify
     it (integrity, signatures, `maia --version`, `maia recovery`).
  2. Preflight: free disk for the database backup, service manager present,
     no newer state than the target can read.
  3. Drain: stop admitting Sessions, let running turns finish up to a deadline,
     checkpoint.
  4. Back up the database to `profiles/<name>/state/backups/<update-id>/`,
     point the service at the new version, restart it, then move `current`.
  5. Verify through the handshake that the running Node reports the target
     version and is ready. Otherwise switch back, restore the backup, restart,
     and record the failed version so it is not retried.
  6. Write a receipt. Keep the two previous versions; remove older ones.
- **Remote Nodes** use the same steps through `maia node update --host <host>`.
- Updating never happens inside a foreground Node; a declined restart leaves a
  pending-restart marker that `maia status` reports.

## Compatibility handshake

Every connection (CLI, SDK, desktop, mobile, MCP, and Node to Node) starts with
`node.hello` before any other operation.

- **Request:** client kind, version, channel and commit; protocol major and
  minor; the capabilities it needs.
- **Response:** Node version, channel and commit; protocol major, minor and
  `minPeerMinor`; capabilities derived from the operation registry
  (`{name, version}`); the pending update, if any.
- **Rules:** a different protocol major is refused with
  `protocol_incompatible`, naming the side that is behind and the fix
  (`maia update`, or `maia node update --host <host>`). Within a major, each
  side must meet the other's `minPeerMinor`. The SDK refuses an operation the
  Node does not advertise before sending it.
- **Skew policy:** a Node is never older than its clients' minimum; clients may
  be up to two minor versions older than the Node; Nodes in one pool stay
  within one minor of each other. Update order: remote Nodes, then the local
  Node, then clients.
- **Tolerant readers:** response schemas accept unknown fields and unknown enum
  members (they decode to an explicit `unknown`), so an additive change never
  makes an older client report a healthy Node as unavailable.
- **Registry diff in CI:** the operation registry is compared with the last
  released snapshot. Additions require a minor bump; removals and incompatible
  changes are refused within a major.

## Desktop

The Tauri app uses the signed Tauri updater with one feed per channel. The
signing key lives only in CI secrets. Because the source repository is private,
feeds and installers are served from a public release location. The app shows
the Node's handshake result and offers the same update flow for the Node it is
connected to.

## Decisions still needed from the owner

- A public host for the installer script and desktop feeds (the source
  repository is private, so npm provenance and GitHub release assets are not
  public).
- Desktop signing and notarization identities, and the Tauri updater key.
- Approval before stable publishing switches from canary mode to staged npm
  publishing with two-factor approval.
