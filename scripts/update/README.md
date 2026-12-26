# Zero-impact update checks

Support for the [ZU track](https://maia-os.vllnt.com/en/docs/maia-node/zero-impact-updates)
([D-196](https://maia-os.vllnt.com/en/docs/decisions#d-196)).

- [`dummy-session.mjs`](./dummy-session.mjs): a deterministic terminal program
  with a checkable output stream. Its [test](./dummy-session.test.mjs) runs in
  `pnpm test:tooling`. The adoption checks (ZU1a) use it as the surviving
  Session, so a hole, duplicate or gap in its output shows up as a failure.
- [`spikes/`](./spikes): the two ZU0 spikes, repeatable with the real process
  host.

## What proves what

The ZU minimum restarts a Node after a drain and resumes by Session ID; it does
not keep processes alive across the restart. Its checks live in the update
pull requests (#181, #182 and #183), not on `main` yet, and not in a separate
suite. Each proves only what the second column says:

| Property                        | Where                   | What it proves                                                                                                                                                                   |
| ------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rollback after a failed upgrade | #181                    | A fake host: a failed restart or a lost Session switches back to the previous release and reports `rolled_back`; a fresh install does not roll back. No real Node restarts.      |
| Session IDs survive the restart | #181                    | The check logic (`recovery.test.ts`) and a bridge to a built Node with no Sessions (`steps.test.ts`). No real Session is restarted and resumed.                                  |
| Drain                           | #182                    | The hold, wait and release calls against a scripted client and a built Node (`drain.test.ts`, `drain.integration.test.ts`). No running turn is drained.                          |
| Kill switch                     | #182                    | The flag file stops an install before the upload, verify, drain and activate steps (`pause.test.ts`, `install.integration.test.ts`).                                             |
| Unit survives a reboot          | #183 and a manual check | The unit file is `enabled` and the user lingers (`steps.test.ts`). That is a setting check, not a reboot. Reboot survival is proven only by the manual check, until PT0 runs it. |

Not covered, and not claimed:

- An N-1 to N upgrade with published artifacts. The tests above use a local
  fake host and the built Node of the same commit.
- The release swap of a packed install under a surviving process, in CI. The
  upgrade suite (`services/node/src/testing/restarts/restart-session.integration.test.ts`,
  on the Linux runner) keeps the dummy Session above across a restart, and
  across an update of 2 Nodes through the updater run and the drain, but in CI
  it swaps a Node by stopping it and starting the next from the same commit
  over the same state. Its packed-install case runs the real swap: the
  updater's install step updates 2 installed Nodes from the previous build to
  the packed canary under the surviving program. A second packed case kills
  the updated Node's main process 3 times; the unit records each crash, and
  the next updater run rolls the Node back to the previous build under the
  surviving program. `pnpm metrics:canary` runs both cases per recorded
  canary, on a host with a user service manager, and the daily Canary update
  workflow runs that command; pull request CI does not.
- A change of code across the swap. Both builds of the packed-install case are
  the same commit, packed as two versions.
- A reboot of a real host (PT0).
