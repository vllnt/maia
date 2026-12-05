## Later, gated

Each track starts only when its gate is met and then needs its own slices and checks.

- **Shared-state plane (D-219):** after a self-hosted spike passes its limits; unlocks the web
  client (D-222), teams, enterprise and federation.
- **Manager thread:** after M4 and M7. **Chat channels as clients, A2A peers:** after B3 and B4.
- **Relay for phones off the private network** (a hosted service, needs owner approval).
  **Over-the-air phone updates:** after ZU1e and an update-server decision. **Phone confirmations
  of Maia mutations:** after a trusted-confirmation design for phones.
- **Previews and devices:** after D5. **Customise Maia (layout diffs, revert):** after M5.
- **Move from an unreachable Node:** after S1 and a fencing epoch per Session. **Automatic
  placement of new Sessions:** after N4 is in daily use.

### COST-1: Usage and cost ledger (after H6-CLI)

Bar: every turn records usage in named units, a person can read usage per Session and per agent, and
an optional cap stops new work when reached.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

### POL-1: Policy dry-run and explain (after CAP)

Bar: every grant decision can be explained, and a dry-run mode reports whether a call would be
denied, without doing the call.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

### CAS-1: Config-as-code plan and apply (after CFG-1g and X1)

Bar: a `.maia` document can be planned, applied and rolled back, and drift against the last applied
digest is visible. Skills sync (X1) stays the skills source; this is the general document path.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

### ENT-1: Typed records (after the shared-state plane, D-219)

Bar: a Workspace can store typed records with a schema, revision and owner, and changes emit events.
Domain objects already in the Node are not this generic store.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

