# Codex turn model

`CodexTurn.tla` models how one Codex turn ends: Codex's own
`turn/completed`, a failure Maia declares (a refused credential or a spent
retry window), or a person's stop, then the one stop window. TLC checks every
order of those events within a few ticks of time. Each rule below is a promise
users depend on, and each one broke at least once:

- `InterruptAnswered`: a person's interrupt settles the turn within the stop
  window, even when Codex ignores `turn/interrupt` (broken before 360622b5f:
  the turn hung and the next queued turn never ran).
- `WorkerGoneOnForcedStop`: a stopped turn Codex never confirmed has no worker
  left running.
- `NoRetryFailureWhileHeld`: no retry window runs out while a request waits on
  a person (broken before bea029ff8).
- `DefiniteNeedsConfirmation`: Maia reports a definite failure only after
  Codex ended the turn; otherwise the outcome stays unknown (broken before
  46191393e and e32baa7e8).

## Run it

`pnpm check:formal` checks the model and replays each past defect; it needs
Java 11 or later on `PATH` and takes about 20 seconds. CI's static job runs it.

## When you change the covered code

The model covers these parts of `../session.ts`: `TurnState`,
`observeCodexError`, `markProgress`, `whileHeld`, `retryDeadline`,
`stopWindowLeft`, `stopExpired`, `stopDeclared`, `stopAsked`, `firstEnd`,
`turnSettled`, and the `interrupt` that `prompt` returns. Each action in the
model names the function it stands for. It was last confirmed against the code
at commit c3a671953.

1. Run `git log --oneline c3a671953..HEAD -- services/node/src/harness/codex/session.ts`.
   No commits, or none that touch the functions above: nothing to do.
2. Otherwise read each change against the model's actions. A new event, wait
   or branch in how a turn ends needs a matching action in the model.
3. Run `pnpm check:formal`. When the model as configured breaks an invariant,
   TLC prints the shortest path to it. Read it as steps in the code: if those
   steps can happen in `session.ts`, the code has the bug, so fix the code, not
   the model. If a step cannot happen there, the model is wrong; make that
   action match the code.
4. Never weaken an invariant to make it pass. A replay that stops failing
   means the model lost that property: restore it.
5. Move the commit in this file forward only after the model matches the code
   at the new commit.

## What it does not cover

It checks the order of events, not the code itself, and only within
`MaxTime` ticks, at most one request waiting on a person, and windows a few
ticks long. It leaves out steering, compaction, the usage limit and the
retry window's start after progress (d008d2cf9). Claude Code, Pi and ACP turns
have no model; their interrupts still wait without a bound.
