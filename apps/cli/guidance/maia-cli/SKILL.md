---
name: maia-cli
description: >
  Operate the public Maia CLI and first-party Pi agent. Discover
  callable commands from classified help, inspect local control-plane state,
  recover receipts, and run maia agent without inventing runtime adapters.
---

# Maia CLI

## Goal

Use the installed `maia` binary as the public client. Treat `maia help --json`
and `maia help session --json` (or any other family) as the command allowlist.

## Main rules

1. Use only families and usage rows present in classified help.
2. Treat `source_implemented_candidate` as release-disabled unless the caller
   explicitly accepts that status.
3. Prefer `--json` for node-facing commands. Read errors from stderr.
4. Put prompts and large or sensitive bodies on bounded stdin where the command
   supports it.
5. Reuse a mutation's command ID and reconcile its receipt after an unknown
   outcome.
6. Use exact project, workspace, session, turn, run, task, worker, and revision
   identifiers. Never infer authority from cwd.

## Implemented foundation

- `maia --json status`
- `maia --json project register <path>`
- `maia --json project list`
- `maia --json project show <project-id>`
- `maia --json workspace list --project <project-id>`
- `maia --json workspace show <workspace-id>`
- `maia --json workspace repository attach <path> --workspace <workspace-id> --expected-revision <revision>`
- `maia --json receipt list`
- `maia --json receipt show <command-id>`
- `maia --json session create --workspace <workspace-id>`
- `maia --json session list --project <project-id>`
- `maia --json session show <session-id>`
- `maia --json session events list --session <session-id>`
- `maia agent`
- `maia agent --print --no-session -- <prompt>`
- `maia agent --json-events --no-session -- <prompt>`

`maia agent` is the first-party official-Pi harness. It is not a selector for
Codex, Claude, installed Pi, or `pi-rpc`. Ambient `~/.pi` resources are not
loaded.

## Do not

- Do not call absent integration or runtime-discovery families.
- Do not write provider-native configuration roots.
- Do not treat a Pi extension as Maia operation authority.
- Do not treat a worktree or Pi process as a sandbox.
- Do not invent a hidden coordinator, current Session, or unbounded target.
