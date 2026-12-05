## AX-1: Experience benchmark suite

Bar: Maia is measurably better for the people and the agents that use it: faster to a first result,
lighter on the host, more resilient to faults, cheaper in tokens and clearer when something goes
wrong. AX-1 turns those claims into a repeatable suite of user stories with numbers, run on every
canary, so a regression fails before it ships. The suite is tool-neutral (a story suite, a metrics
collector, a fault injector and a public adapter interface); this repository ships only the Maia
adapter. Canary-only, no spend: runs use existing logins and local fixtures.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

First targets, Maia's own budgets enforced by AX-1g: first run to first reply within 60 s with 0
interventions after login and at most 3 commands; recovery after a kill mid-turn within 10 s with 0
queued messages or approvals lost; a Node with 16 idle Sessions within 400 MiB RSS; 100% of list
and read commands with `--json` and documented exit codes, and of every command with `--help`
examples and `--help --json` matching the reference; an unattended goal on the reference
fixture succeeds in at least 9 of 10 runs with 0 interventions; 0 Sessions dropped during an update;
an error clarity average of at least 2.5, with a stable code on every error. They must hold on two
consecutive canaries. Proof: the story `budgets` in `scripts/benchmarks/stories/*.yaml` hold the time,
intervention, command, recovery and memory numbers; the `update-while-running` verifier proves 0
dropped Sessions; CLI-1c, CLI-1f, CLI-1h and CLI-1i prove the 100% CLI claims; AX-1f scores error
clarity.

