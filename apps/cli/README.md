# @maiaos/cli

The `maia` command-line tool and MCP server for Maia OS: start, drive, observe
and stop swarms of AI coding agents (Claude Code and Codex workers) from a
terminal, a script or another agent.

> **Pre-release.** Maia publishes `canary` builds to npm only, and `latest` follows the newest
> one (earlier nightly builds are historical). They are not release-qualified,
> and Maia has no stable release
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)).

## Requirements

- Node.js 24.22.1.
- macOS on Apple silicon or Linux x64, the platforms the Node runs on.
  Windows is not supported.
- A running [Maia Node](https://github.com/vllnt/maia/blob/main/services/node/README.md),
  installed as its requirements say (on Linux, a umask of `022` and pnpm's
  `clone-or-copy` import method).
- Claude Code or the Codex CLI, for workers.

## Install

```sh
pnpm add -g --ignore-scripts --config.package-import-method=copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/cli@canary
```

From a source checkout, `pnpm dev:cli` installs `maia` for that checkout and
`pnpm maia <args>` runs it without installing. See
[Run Maia from a source checkout](https://github.com/vllnt/maia/blob/main/docs/contributing/development.mdx#run-maia-from-a-source-checkout).

## Usage

With a Node running, these commands take you to a first Session. The
[quick start](https://github.com/vllnt/maia/blob/main/docs/getting-started/quick-start.mdx)
explains each one.

```sh
maia status                # the Node reports ready
maia setup                 # in your repository: uses your installed coding-agent CLI as a worker account,
                           # registers the repository as a Project, grants it the account; prints the project ID
maia session create --project <project-id> --base HEAD --harness claude-code --text 'Describe this repository in five lines.'
```

`--json`, written before the command as in `maia --json project list`, prints
one bounded JSON result for scripts and LLMs. A mutation takes a command ID you
choose with `--command-id`; retry with the same one and the Node replays the
first result instead of acting twice. `maia help` lists every command, `maia help
--json` describes them, and `maia doctor` checks the installation, the Node and
the accounts.

`maia mcp` serves the same operations as MCP tools over stdio, and `maia agent`
runs Maia's own coding agent. `maia mcp server add|list|remove` keeps the
Node's registry of MCP servers, which `maia session create --mcp` and
`maia agents create --mcp` give a Claude Code or Codex Session; `--tools`
picks the Maia tool groups it starts with.

`maia project link|unlink` links a repository or a folder to a Project on the
Node `--node` names, and `maia project links list` reads that Node's links. A
folder link names a folder on that Node's own machine, which the Node checks.

## Status

**Source candidate.** Every Node-facing command goes through
[`@maiaos/sdk`](https://github.com/vllnt/maia/blob/main/packages/sdk/README.md),
and many command families are release-disabled; `maia help --json` reports
each command's availability. The first-owner bootstrap of a Node
(`maia node bootstrap`) is a source candidate and release-disabled; see
[team Workspaces and Control Nodes](https://maia-os.vllnt.com/en/docs/team-workspaces-and-control-nodes).

## Links

- [CLI reference](https://maia-os.vllnt.com/en/docs/reference/cli):
  grammar, JSON output and exit codes
- [Normative contracts](https://maia-os.vllnt.com/en/docs/reference/contracts)
- [Security policy](https://github.com/vllnt/maia/blob/main/.github/SECURITY.md)
- [Repository](https://github.com/vllnt/maia)
