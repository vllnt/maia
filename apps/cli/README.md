# @maiaos/cli

The `maia` command-line tool and MCP server for Maia OS: start, drive, observe
and stop swarms of AI coding agents (Claude Code and Codex workers) from a
terminal, a script or another agent.

> **Pre-release.** Maia publishes `canary` builds to npm only, and `latest` follows the newest
> one (earlier nightly builds are historical). They are not release-qualified,
> and Maia has no stable release
> ([D-202](https://github.com/vllnt/maia/blob/main/docs/decisions.md#d-202)).

## Requirements

- Node.js 24.22.1.
- A running [Maia Node](https://github.com/vllnt/maia/blob/main/services/node/README.md).
- Claude Code or the Codex CLI, for workers.

## Install

```sh
pnpm add -g @maiaos/cli@canary
```

From a source checkout, `pnpm dev:cli` installs `maia` for that checkout and
`pnpm maia <args>` runs it without installing. See the
[quick start](https://github.com/vllnt/maia#quick-start).

## Usage

```sh
maia status                                    # the Node reports ready
maia --json project list
maia --json project register . --name app --command-id project-1
maia --json session create --project <project-id> --executor codex-cli --base HEAD --message 'Fix the build' --command-id create-1
```

`--json` prints one bounded JSON result for scripts and LLMs. A mutation takes
a command ID you choose; retry with the same one and the Node replays the first
result instead of acting twice. `maia help` lists every command, `maia help
--json` describes them, and `maia doctor` checks the installation, the Node and
the accounts.

`maia mcp` serves the same operations as MCP tools over stdio, and `maia agent`
runs Maia's own coding agent.

## Status

**Source candidate.** Every Node-facing command goes through
[`@maiaos/sdk`](https://github.com/vllnt/maia/blob/main/packages/sdk/README.md),
and many command families are release-disabled; `maia help --json` reports
each command's availability. The first-owner bootstrap of a Node
(`maia node bootstrap`) is a source candidate and release-disabled; see
[team Workspaces and Control Nodes](https://github.com/vllnt/maia/blob/main/docs/team-workspaces-and-control-nodes.md).

## Links

- [CLI reference](https://github.com/vllnt/maia/blob/main/docs/reference/cli.md):
  grammar, JSON output and exit codes
- [Normative contracts](https://github.com/vllnt/maia/blob/main/docs/reference/contracts.md)
- [Security policy](https://github.com/vllnt/maia/blob/main/SECURITY.md)
- [Repository](https://github.com/vllnt/maia)
