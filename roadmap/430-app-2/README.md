## APP-2: The Maia panel, local first

Bar: the owner runs their standing agents, routines, agent mail, skills, tool servers, approvals
and agent-written pages from a web panel that their own Node serves, on one shared web UI
package (D-278). The order is the local panel, desktop, then mobile. Each screen is a projection of Node operations
through `@maiaos/sdk`; a screen whose operations a Node lacks shows a named "not on this Node
yet" state, and the missing operation goes to the runtime lane as an `[APP-1 -> runtime]` issue
(#389 for APP-2.3r, #387 for APP-2.3s, APP-2.4r and APP-2.4s). Each local journey runs in
`apps/panel/e2e/<surface>.spec.ts` on the `test-node` browser-test project: an isolated built Node
in test mode serves the panel on loopback, and the browser signs in with a pairing code. Proof
rows are in `.mission/DOD.md` under APP-2. Screens use `@vllnt/ui-core` tokens; a missing atom is a
marked local stand-in requested from the design-system lane.

Dogfood scope (owner, 22 November 2026; D-278 item 12): until the live dogfood on 24 November,
only APP-2.0, APP-2.1, APP-2.2a, APP-2.3r, APP-2.3a, APP-2.3b and APP-2.3c run. Two task sessions
build the routines screens (APP-2.3a) and the Sessions, agents, steer and goal screens (APP-2.3b)
on the shared core; the app lead merges them. The other rows are deferred until after the
dogfood and keep their order.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

