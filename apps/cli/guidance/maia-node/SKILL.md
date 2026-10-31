---
name: maia-node
description: >
  Check a Maia Node's health and reach local or remote Nodes with --node and
  --profile through the public CLI. Use when an agent must find which Node a
  command ran on, see whether a Node is ready, or register another Node.
---

# Maia Node

A Node is the one place Maia keeps state and runs work. The CLI is a client of
it. Confirm each command on `maia help node --json` before use.

## Rules

1. Pass `--json` and read results from stdout and errors from stderr.
2. `--node <name>` sends a Node-backed command to a registered remote Node.
   `--node local` names this machine. `--profile <name>` picks a local profile.
   A flag beats `MAIA_NODE` and `MAIA_PROFILE`, which beat the default.
3. A command that manages this machine's Nodes, such as `maia node list`,
   refuses `--node`.
4. An id belongs to one Node. A missing id (`resource_not_found`, exit 66) on
   the selected Node does not prove it is absent everywhere; check the Node
   selection and retry with the `--node` that holds it.
5. Exit code 69 means the Node is unavailable. Report it; do not start a Node
   unless the caller asked for it.

## Implemented

```sh
maia --json status
maia --json node status
maia --json --node local node status
```

`node monitor` prints a one-time loopback URL for the admin monitor.

## Source candidates (release-disabled)

```sh
maia --json node list
maia --json node register <host> --name <name> --dry-run
maia --json node remove <node> --dry-run
```

`node register`, `node install` and `node remove` preview with `--dry-run`.
Confirm the preview only on the caller's request, from stdin with
`--confirm-stdin`.

## Do not

- Do not copy a Node's credentials or tokens into a prompt, a file or a log.
- Do not expose a Node beyond loopback or its tailnet.
- Do not remove a Node with `--purge` unless the caller named that.
