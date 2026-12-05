## PVL-1: Provider accounts and agent CLI lifecycle

Bar: a person connects each model-provider account to a Node once, from the CLI or the SDK, and
the Node does the rest: it installs the agent CLIs that the declared config names on every Node
that needs them, keeps them on a pinned or auto-updated version without dropping a Session, runs
several accounts per provider side by side, and moves a turn to the next healthy account when one
hits its usage limit. Today this takes a hand-built setup per machine (a local proxy in front of
the agent CLIs, one login per account, manual updates); PVL-1 replaces it with Node operations. A
new provider is one provider plugin that declares its install, auth, health, update and removal
steps; adding one needs no Node code change. Secrets stay in the Node secret store and are only
ever named by reference (SEC); no value appears in output, events, hooks, receipts, logs or
transcripts. Third-party CLI versions become eligible for automatic install or update only once
they have been published for at least 7 days. D-264 records the owner's 21 November request.
PVL-1 is not in Phase 1: it builds on SEC, N3, N5, X1, H7, ZU1a and ZU1c, so it is the first
headless track proposed for Phase 2; PVL-1a and PVL-1b may start in parallel with the Phase 1 tail
once their Depends are done. Maia keeps the official agent CLIs and SDKs as its engines (no
custom agent loop) and routes all model traffic through a self-hosted compatible gateway with a
scoped key per deployment (D-280). PVL-1m goes first, ahead of the in-flight row's next step,
with the minimal gateway-account surface it needs (D-281); then native steer on both executors
(S6n), GOAL-1a and GOAL-1b, and one worktree per Session (D8-RT). The DF milestones below date
them.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: a clean Node reaches every declared runtime healthy within 10 min of
pairing; 0 secret values in any output; 0 installs younger than 7 days; 0 dropped Sessions across
updates; usage-limit failover on the next turn; a new provider added with 0 Node source changes.

