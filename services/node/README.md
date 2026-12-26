# @maiaos/node

Maia Node, the local authority of Maia OS: one process per machine and profile
that owns Sessions, turns, worker accounts, durable state, event order and
receipts for swarms of AI coding agents.

> **Pre-release.** Maia publishes `canary` builds to npm only, and `latest` follows the newest
> one (earlier nightly builds are historical). They are not release-qualified,
> and Maia has no stable release
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)).

## Requirements

- Node.js 24.24.0.
- macOS on Apple silicon or Linux x64, the platforms whose process host the
  published builds ship (Linux is a source candidate). Windows is unsupported
  and fails with `platform_unsupported`.
- On Linux, install from a shell with a umask of `022`: the Node refuses a
  package file another user could rewrite. Also set pnpm's
  `packageImportMethod` to `clone-or-copy` before you install: the Node
  refuses a process host with a second hard link, which pnpm makes on ext4.
  Worker containment also needs a delegated cgroup v2 subtree
  and Linux 6.12 or later
  ([operations](https://maia-os.vllnt.com/en/docs/operations)).
- Claude Code or the Codex CLI, for workers.

## Install

```sh
pnpm add -g --ignore-scripts --config.package-import-method=copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/node@canary
```

Install the [`maia` CLI](https://github.com/vllnt/maia/blob/main/apps/cli/README.md)
with it to drive the Node.

## Usage

Run the Node in the foreground, then check it from a second terminal with the
CLI:

```sh
maia-node --profile <name>             # --profile defaults to "default"
maia --profile <name> status           # the Node reports ready
```

The Node binds `127.0.0.1` only and writes an owner-private connection
descriptor and credential to its profile directory. It binds the port it served
on last time, kept in an owner-only `loopback-port` file in the profile's state
directory, so a restart serves from the same origin; on a first start, or when
that port is taken (the Node then logs `maia.node.origin_changed`), it binds a
free port and keeps that one. Every client reaches it through `@maiaos/sdk`;
none of them owns state.
To use the local web panel from another machine of your private network, see
[Serve the panel to another machine](https://github.com/vllnt/maia/blob/main/docs/getting-started/serve-the-panel.mdx).

From a source checkout, `pnpm dev:node` runs a Node inside an isolated dev
worktree and never touches your real `~/.maia`. See the
[quick start](https://github.com/vllnt/maia#quick-start).

## Model proxy

`maia-model-proxy` (source candidate) forwards one Session's model requests
to one gateway Connection's upstream. The Node does not start it yet; run it
by hand:

```sh
printf '%s\n' "$SESSION_TOKEN" | maia-model-proxy --host 127.0.0.1 --port 0 \
  --upstream https://api.example.com/v1 --connection <connection id> \
  --accounts-directory <profile accounts directory>
```

It prints `{"port":N}` once it listens. It binds a loopback IP literal and
nothing else, answers 401 without the Session's bearer token, reaches the
upstream's host over HTTPS and no other, resolves that host itself and
refuses loopback, private, link-local and reserved addresses, checks every
redirect target the same way, streams responses chunk by chunk and keeps no
state between requests. It reads the Connection's key on each request and
sends it as the bearer token; the key never reaches its output, logs or
errors. It only reads a profile and never changes it:

- `--accounts-directory` alone reads the profile's owner-private key files.
- Adding `--state-directory <profile state directory>` also follows the
  profile's `secret-store.json`: the macOS Keychain on macOS or systemd-creds
  on Linux, through `security -i` or `systemd-creds decrypt` alone. A
  profile with no marker keeps its key files. A marker for another host
  fails closed before the proxy listens.
- `--key-env MAIA_GATEWAY_API_KEY[_SUFFIX]` instead reads a key the
  Connection references in the environment. It cannot be combined with the
  directories.

`--allow-loopback-upstream` admits a gateway on this host's loopback, such as
`http://127.0.0.1:8080`: requests go to that exact origin and to loopback
addresses alone, and a redirect anywhere else is refused. The proxy refuses
the flag with any other upstream.

## Status

**Source candidate.** The Node validates and authorizes each operation, stores
the result in SQLite, writes a receipt and runs Codex and Claude Code workers
as child processes under a native process host. On Linux,
`maia-node remote install --local` installs a managed background service on
this machine. On macOS, `maia-node service install` installs the selected
release as a per-user background service that the Desktop app attaches to
([install](https://github.com/vllnt/maia/blob/main/docs/getting-started/install.mdx)); it is tested against a
stand-in for the service manager and not yet proven on a Mac. The service
commands write no receipt, like `maia-node release use`: the Node is not
running when they run. Other systems are planned.

## Links

- [Node architecture](https://maia-os.vllnt.com/en/docs/maia-node/architecture)
- [Operations](https://maia-os.vllnt.com/en/docs/operations):
  lifecycle, remote Nodes, SQLite, backup and observability
- [Vendor executors](https://maia-os.vllnt.com/en/docs/maia-swarm/external-executors)
- [Security policy](https://github.com/vllnt/maia/blob/main/.github/SECURITY.md)
- [Repository](https://github.com/vllnt/maia)
