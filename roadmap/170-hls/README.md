## HLS: headless setup, configuration and migration

Bar: Maia setup, configuration and migration are fully doable through the CLI, headless and drivable by an agent, so that an external assistant agent runs the whole setup and the migration from a person's current stack with no person at a graphical screen (owner, 28 November 2026, D-424).

Rules for every setup, configuration and migration surface:

- Every action has a CLI command; no step is screen-only or file-edit-only.
- `--json` on everything, and stable documented exit codes.
- `--yes` and a non-interactive mode.
- Idempotent: a re-run is safe.
- `--dry-run` with a preview, and a plan can be applied by its digest, so an agent shows a person the preview first.
- Confirmation, authorization and ownership rules are not weakened: `--yes` works only where the actor's role may confirm, and a secret value enters by standard input or a file reference only, never an argument, never printed.

Where an earlier decision kept an action to the desktop app only, the CLI path is added under the same confirmation rules (D-424). Today a two-phase command is applied by piping its `--json --dry-run` preview back into `--confirm-stdin` (`apps/cli/src/command-line/two-phase/two-phase.ts`); apply by digest names that preview by its digest instead. The "today" part of a row was read in the code on main at 3df63719; nothing in this section was run. A row that points to another row adds no check of its own: one row owns each check.

MIG-1 is the generic-format front of the IMP-1a importer contract: `maia migrate plan`, `apply` and `verify` read one documented format (`maia.migration/v1`), and there is one importer, not two (D-425). IMP-1b to IMP-1d become sources that produce that same format. `maia migrate` is a CLI composition of the Node's existing operations, not a new Node operation (D-431): the plan is a forecast made from reads, and at apply each item goes through its own Node preview, confirmation and receipt.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

