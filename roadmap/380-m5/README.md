## M5: Desktop, one place for everything

Deferred until after the dogfood (D-283): the local web panel served by the Node comes first.

Bar: a day of agent work across several Nodes needs no terminal on Desktop, proven by the D3, D5,
D6, D7, D8-UI and D9 journeys in `pnpm --filter @maiaos/client test:e2e` (desktop-chromium at
1440x960), the D4 and D8-RT runtime tests and `pnpm --filter @maiaos/desktop test:headless` with 0
console errors. Every row builds on the
existing cockpit, terminal and interaction views. Generic parts that `@vllnt/ui-native` will supply
(T2) use a marked local stand-in until then, as D2 does. M5 is not in goal v2.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

