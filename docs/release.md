# Release, update and compatibility

Status: design for the distribution stages RL0–RL5 in the
[roadmap](../ROADMAP.md#distribution-channels-cicd-updates-and-compatibility)
([decision](./decisions.md#d-043)). Implemented: `version.txt` (`0.0.0`),
the pull request and `main` pipeline under [CI/CD](#cicd), and
`.github/workflows/publish.yml`, which publishes only `v0.1.0-canary.N` tags to
the `canary` dist-tag, only when the repository variable `CANARY_ENABLED` is
`true`, and refuses the stable `v0.1.0` tag. Source candidate: the version and
channel logic in `scripts/release/version.mjs` (tested; no workflow calls it
yet). Everything else is planned.

Maia runs on other people's machines next to their work, so a release that
breaks an existing install is worse than a late one. Publishing stays in canary
mode until the owner turns a channel on; that is a repository setting, not new
work.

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

All public packages (`@maiaos/protocol`, `sdk`, `agent`, `node`, `cli`, the
platform packages below) and the desktop app share one version.

- `version.txt` holds the last stable release (`0.0.0` today; nothing is
  released).
- The upcoming version is computed from the Conventional Commits since the last
  stable tag: `feat` raises the minor; `fix` or no relevant commit raises the
  patch; `!` or `BREAKING CHANGE` raises the minor while the major is 0 (the
  major after 1.0). With `0.0.0` and `feat` commits the line is **0.1.0**.
- Pre-releases are pre-releases of that upcoming version, so they sort after
  every earlier release and before the stable release they lead to. CI derives
  them (RL1) and never commits them. Commit identity lives in build metadata,
  not in the version.
- The channel is always derived from the version suffix:

| Channel | Version                    | npm dist-tag | Built from                                                 | Who uses it                 |
| ------- | -------------------------- | ------------ | ---------------------------------------------------------- | --------------------------- |
| stable  | `0.1.0`                    | `latest`     | promotion of a `next` build after its soak                 | everyone by default         |
| next    | `0.1.0-rc.N`               | `next`       | promotion of a nightly build                               | early adopters              |
| nightly | `0.1.0-nightly.YYYYMMDD.N` | `nightly`    | `main`, on a schedule, when `main` changed and CI is green | the team and opted-in users |
| canary  | `0.1.0-canary.N`           | `canary`     | any green `main` commit, on demand                         | development only            |

- Nightly runs at most every 6 hours and only when `main` has new commits with a
  green CI run on that exact commit.
- Soak before promotion: nightly to next after 24 hours without a regression
  report; next to stable after 7 days. Stable releases at most once a week.
- A bad release is never unpublished: deprecate it, move the dist-tag back to
  the previous good version, ship a fix as a new version.
- The release workflow writes the changelog from the same commits, tags the
  release (for example `v0.1.0-nightly.20261001.1`), creates the GitHub release
  with artifacts and digests, and links the evidence of every gate.

## CI/CD

**Pull requests and pushes to `main`** are implemented; the jobs and scope
rules are in [development](./development.md#ci). The target is under 10 minutes
for a typical change, with the pnpm store and Turborepo cache restored from the
GitHub Actions cache (no hosted remote cache). Actions are pinned to commit
SHAs; new dependency versions wait pnpm's minimum release age (the default, one
day), except the packages excluded in `pnpm-workspace.yaml`.

**Release pipeline** (planned, RL0–RL1; one workflow for every channel):

1. Resolve the exact commit and require a green `main` CI run on it.
2. Build once per platform: `darwin-arm64` on macOS and `linux-x64` on Linux,
   each with its own native process host. Pack every package and record its
   digest.
3. Test the tarballs, not the workspace: a clean install and an
   upgrade-from-published-versions run on macOS and Linux (install, start the
   Node as a service, handshake, run a worker on a fixture, drain, update, check
   the running version, roll back).
4. Publish the exact tarballs to the channel's dist-tag with trusted publishing
   (OIDC, no stored tokens). Stable also needs a human approval.
5. Verify the registry serves the same integrity, then create the tag, the
   GitHub release and the changelog.

**Platform packages.** The Node embeds the digest of its native helper at build
time, so each platform gets its own package (`@maiaos/node-darwin-arm64`,
`@maiaos/node-linux-x64`) holding the Node bundle and helper built together.
`@maiaos/node` and `@maiaos/cli` depend on them as optional dependencies and
select the one for the running OS, as esbuild does.

## One home: `~/.maia`

Planned for RL3 ([decision](./decisions.md#d-042)). Everything Maia keeps
for a user lives in `~/.maia` (or `MAIA_HOME`) on every OS: installed versions,
settings, accounts, each Node's state and its sockets. A project keeps its
versioned intent in its own `.maia/` folder.

Today the files are split:

| What                                              | Where today                                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| accounts, agent settings, agent home              | `~/.maia/auth.json`, `~/.maia/config.toml`, `~/.maia/agent/` (`MAIA_AGENT_HOME` overrides the last)                        |
| Node database                                     | `~/Library/Application Support/Maia/state/<profile-hash>/` on macOS; `$XDG_STATE_HOME/maia/state/<profile-hash>/` on Linux |
| Node events (`events.ndjson`)                     | the same roots with `observability/` instead of `state/`                                                                   |
| socket, connection descriptor, bearer token, lock | `$XDG_RUNTIME_DIR/maia/<profile-hash>/` on Linux when set, otherwise `$TMPDIR/maia-<uid>/<profile-hash>/`                  |

(`$XDG_STATE_HOME` defaults to `~/.local/state`. Sources:
`packages/agent/src/home/maia-home.ts`, `services/node/src/runtime/profile-paths.ts`,
`packages/protocol/src/local-node/profile-location.ts`.)

RL3 moves them into this layout:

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

- **Versions live inside the home.** Install, update and rollback are directory
  operations in one place; removing Maia is removing `~/.maia`. A development or
  test install is another version and profile in the same home, not a second
  home such as `~/.maia-dev`. Isolated automated tests still point `MAIA_HOME`
  at a temporary directory.
- **A service runs an exact version.** The LaunchAgent or systemd unit names
  `versions/<v>/bin/maia node serve --profile <name>`, never `current`, so a CLI
  update never changes a running Node's version. Only `maia update` moves a
  Node, through the steps under [Updates](#updates).
- **Retention.** Keep `current`, every profile's active, previous and pending
  versions, and any version a live process runs; remove the rest after a
  successful update, under the install lock. A Node.js runtime goes when no kept
  version uses it.
- **Sockets.** `run/<hash>/` holds the sockets while their paths fit the
  100-byte limit; a longer `MAIA_HOME` falls back to `$TMPDIR/maia-<uid>/<hash>`.
  A stale socket is removed only while holding the instance lock.
- **Project and user scope.** Settings in `<project>/.maia/` apply to that
  project and win over `~/.maia/config.toml`. A project `.maia/` never holds
  secrets, runtime state or installs. The home directory is never treated as a
  project, so `~/.maia` is always the user home.
- **Migration from the split layout** (automatic, on the first start of a
  version that knows the new layout, with no Node running): take the install
  lock and each profile's instance lock; copy each profile's database with a WAL
  checkpoint and `VACUUM INTO`, check its integrity, copy its observability
  files, write a receipt; rename the old directories to `*.migrated-<time>`
  instead of deleting them; write `layout.json` last. If both layouts hold live
  data, stop and report it rather than choosing one.

## Install

Planned for RL3. One command, identical on macOS and Linux, run locally or over
SSH:

```text
maia-install [--channel stable|next|nightly|canary] [--version <exact>]
```

It installs a private, pinned Node.js runtime and the requested Maia version
into `~/.maia/versions/<version>/` (nothing global, no `sudo`), verifies npm
integrity and registry signatures, points `~/.maia/current` at it, links
`~/.local/bin/maia` to `~/.maia/bin/maia`, and registers the Node as a user
service pinned to that version: a LaunchAgent on macOS, a systemd user unit on
Linux (`Delegate=yes`, `DelegateSubgroup=node`, lingering enabled; Linux 6.12 or
later for worker confinement). It ends with `maia status`. Running it again is a
no-op or an update. `maia remote install <host>` runs the same installer over
SSH.

## Updates

Planned for RL4.

- **Check.** The Node checks its channel's dist-tag once a day with jitter,
  caches the answer and reports it in `node.status`; offline checks stay silent.
  The CLI prints a one-line notice from that cache in interactive terminals
  only. `MAIA_NO_UPDATE_NOTIFIER=1` turns the notice off.
- **Policy.** Per install: `auto`, `notify` (default) or `off`, plus the
  channel. It lives in Node runtime configuration; changing it goes through
  preview, confirmation and a receipt. `auto` applies only when no Session is
  running; stable updates wait 3 days after release.
- **Apply** (`maia update [--channel] [--version] [--yes]`):
  1. Install the target side by side in `~/.maia/versions/<version>/` and verify
     it (integrity, signatures, `maia --version`, `maia recovery`).
  2. Preflight: free disk for the database backup, service manager present, no
     newer state than the target can read.
  3. Drain: stop admitting Sessions, let running turns finish up to a deadline,
     checkpoint.
  4. Back up the database to `profiles/<name>/state/backups/<update-id>/`, point
     the service at the new version, restart it, then move `current`.
  5. Verify through the handshake that the running Node reports the target
     version and is ready. Otherwise switch back, restore the backup, restart,
     and record the failed version so it is not retried.
  6. Write a receipt. Keep the two previous versions; remove older ones.
- **Remote Nodes** use the same steps through `maia node update --host <host>`.
- Updating never happens inside a foreground Node; a declined restart leaves a
  pending-restart marker that `maia status` reports.

## Compatibility handshake

Planned for RL2 ([decision](./decisions.md#d-044)). Every connection
(CLI, SDK, desktop, mobile, MCP, and Node to Node) starts with `node.hello`
before any other operation. Protocol versioning rules are in
[contracts](./reference/contracts.md#version-and-compatibility-policy).

- **Request:** client kind, version, channel and commit; protocol major and
  minor; the capabilities it needs.
- **Response:** Node version, channel and commit; protocol major, minor and
  `minPeerMinor`; capabilities derived from the operation registry
  (`{name, version}`); the pending update, if any.
- **Rules:** a different protocol major is refused with `protocol_incompatible`,
  naming the side that is behind and the fix (`maia update`, or
  `maia node update --host <host>`). Within a major, each side must meet the
  other's `minPeerMinor`. The SDK refuses an operation the Node does not
  advertise before sending it.
- **Skew policy:** a Node is never older than its clients' minimum; clients may
  be up to two minor versions older than the Node; Nodes in one pool stay within
  one minor of each other. Update order: remote Nodes, then the local Node, then
  clients.
- **Tolerant readers:** response schemas accept unknown fields and unknown enum
  members (they decode to an explicit `unknown`), so an additive change never
  makes an older client report a healthy Node as unavailable.
- **Registry diff in CI:** the operation registry is compared with the last
  released snapshot. Additions require a minor bump; removals and incompatible
  changes are refused within a major.

## Desktop

Planned for RL5. The Tauri app uses the signed Tauri updater with one feed per
channel. The signing key lives only in CI secrets. Because the source repository
is private, feeds and installers are served from a public release location. The
app shows the Node's handshake result and offers the same update flow for the
Node it is connected to. The release host, signing identities and the approval
to leave canary mode are pending owner decisions
([decision log](./decisions.md#d-043)).
