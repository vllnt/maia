---
name: maia-orchestration
description: >
  Coordinate source-candidate, release-disabled local-v1 Maia Runs through the
  public CLI: create, list, show, task list and show, inbox check and ack,
  questions, and dispatch show or settle-terminal. Use when an external agent
  is the explicit Run coordinator. Do not treat these commands as
  release-enabled, worker assignment, or Orca equivalence.
---

# Maia orchestration

Every command in this Skill is a **source-implemented candidate,
release-disabled**. Confirm the usage exists on `maia help run --json` and is
tagged `source_implemented_candidate` before running it. Do not start a
worker, waiter, harness, or model turn.

## Identity

Supply explicit ids. Do not infer a Run from the terminal, cwd, Git, or
environment. Do not use `--scope current`, `--from`, or `--preamble`.

After `run create`, keep `run.id`, `run.revision`, `dispatch.id`,
`dispatch.revision`, both mailbox ids and revisions, and `receipt.commandId`
from the compact CLI projection. Recover a Task objective with
`run task show`. Recover Dispatch identity with `run dispatch show`.

## Candidate commands

Label every invocation as release-disabled when you describe it.

- `maia --json run create --workspace <workspace-id> --terminal <terminal-id> --graph-stdin`
- `maia --json run list --workspace <workspace-id>`
- `maia --json run show <run-id>`
- `maia --json run task list --run <run-id>`
- `maia --json run task show <task-id> --run <run-id>`
- `maia --json run inbox check --run <run-id> --owner <run|dispatch> --owner-id <id> --coordinator-epoch 1`
- `maia --json run inbox ack <delivery-id> --run <run-id> --owner <run|dispatch> --owner-id <id> --expected-mailbox-revision <revision> --coordinator-epoch 1`
- `maia --json run question open --run <run-id> --dispatch <dispatch-id> --subject <text> --body-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1`
- `maia --json run question reply <question-id> --run <run-id> --dispatch <dispatch-id> --answer-stdin --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1`
- `maia --json run question cancel <question-id> --run <run-id> --dispatch <dispatch-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --expected-question-revision <revision> --coordinator-epoch 1`
- `maia --json run dispatch show --run <run-id>`
- `maia --json run dispatch settle-terminal <dispatch-id> --run <run-id> --expected-run-revision <revision> --expected-dispatch-revision <revision> --coordinator-epoch 1`

Put the Task graph, Question body, and reply answer on stdin.

## Do not run

Do not wait, watch, or poll an inbox. Do not assign a worker. Do not settle a
caller-selected outcome. `settle-terminal` only records the Terminal's exact
unavailable failure. Do not teach Skill install/sync or extra runtime probes.

A compact CLI projection is not a protocol change. The SDK remains lossless.
No Orca command is equivalent.
