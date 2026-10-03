# `@maiaos/client-core`

Platform-neutral client use cases for Maia OS: Effect services that sit between
the Desktop and mobile renderers and [`@maiaos/sdk`](../sdk/README.md), so
every client reads Maia Node state and sends requests the same way.

The package owns client-side validation, deadlines, cancellation, recovery of
uncertain requests and projections of Node state. It owns no transport,
credentials, native API, Node lifecycle or durable state: the SDK is the
protocol client and Maia Node is the authority. Its only consumer today is the
shared Expo client, [`@maiaos/client`](../../apps/client/README.md).

## Install

Private workspace package, not published:

```json
{ "dependencies": { "@maiaos/client-core": "workspace:*" } }
```

## Example

```ts
import { makeNodeStatusClientService } from "@maiaos/client-core/node-status";
import { validateVoiceProposal } from "@maiaos/client-core/single-session";
import { makeTerminalClientService } from "@maiaos/client-core/terminal";
import { makeWorkspaceScopeService } from "@maiaos/client-core/workspace-scope";
```

Each factory returns an Effect service that the renderer composes with a
platform transport; React components only render its state.

## Key concepts

| Entry point                        | Responsibility                                                                                                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boot`                             | The Desktop boot sequence: lifecycle status, one start, then status reads until the host reports a ready Node                                                                                 |
| `navigation`                       | Route names, the `?q=&state=&page=` list query, parent routes and the one pagination model                                                                                                    |
| `node-status`                      | One truthful, point-in-time Node status projection                                                                                                                                            |
| `workspace-scope`                  | The one active Workspace scope, loaded from and replaced only by Node                                                                                                                         |
| `single-session`                   | Voice setup, Node-provided orchestrator context and local proposals                                                                                                                           |
| `terminal`, `terminal-unavailable` | Live terminal client and its explicit unavailable state                                                                                                                                       |
| `interaction`, `interaction-view`  | Record-only questions and answers, with recovery of unknown outcomes                                                                                                                          |
| `presentation`, `portfolio`        | Bounded Workspace, Project and Session list reads                                                                                                                                             |
| `cockpit`                          | Work cockpit per Node and a combined view: one bounded index, one change feed, attention, lists, launcher search, single or bulk Session creation over the SDK batch and first-run onboarding |
| `session-view`                     | Focused Session detail: live items over `session.attach`, recent turns, summary, diff and a send, interrupt and wait composer                                                                 |
| `commands`                         | The keyboard command registry: stable IDs, rebindable keymap, conflicts                                                                                                                       |
| `node-registry`                    | The local and registered remote Nodes a client addresses: connecting, ready, stale or unreachable (with ssh's reason)                                                                         |
| `session-attach`                   | The SDK's Session attach reducer, re-exported unchanged                                                                                                                                       |
| `dictation`                        | Composer dictation state: listening, partial text at the caret, cancel, language                                                                                                              |

- **Deadlines and uncertainty.** Every request gets a unique message ID from
  the package `IdGenerator` (Effect `Random` by default) and a 5.5-second
  client deadline. A timed-out query is retryable; a timed-out
  mutation is `outcome_unknown` and is reconciled with its original command
  ID, never retried as a new one.
- **Fail closed.** Token, Workspace, orchestrator and relay services are
  unavailable by default. A proposal or preview is never evidence of delivery;
  only an exact Node preview enables explicit confirmation.
- **No hidden authority.** Browsing owns no execution focus or mutation
  authority, and errors carry only bounded reason codes, never credentials or
  request envelopes.

## Status

Source-implemented candidate; its terminal, voice, interaction and cockpit
services are not release-qualified. The cockpit follows today's
`observe.events` feed; the planned R1 aggregate subscription, view store and
reconnect policy will replace its index load here; see the
[client architecture](../../docs/clients/architecture.md).

- **Bulk creation.** A preview fixes every target, task and command ID and
  carries a digest; one confirmation runs it once, within its expiry. Each
  item reports its receipts or the Node's refusal (for example `saturated`
  when an account has no free slot); `creationOutcomeDetail` names the
  refusal, the command to reconcile after an unknown outcome and the last
  receipt, all taken from the SDK outcome. A retry replays the same commands and
  request bodies, so the Node answers the original results. The Run ledger
  (S19) joins as a second `CreationDispatch`.
- **Onboarding.** `makeOnboarding` reads vendor accounts from Connection
  records, scans native sessions as metadata (titles only when a person turns
  them on), registers repositories, and runs adoption as a preview, then one
  confirmation request per item, each opening the Desktop native sheet. A declined or uncertain confirmation stops the batch;
  confirming again resends the same preview IDs. One-click use of signed-in
  CLIs waits for `connection.detect` (`CliDetection` placeholder).
- **Timeline seam.** `session-view` reads final turn text through a
  `TimelineSource`; the S12b `reduceSessionAttach` source plugs in there.

## Development

```sh
pnpm --filter @maiaos/client-core build
pnpm --filter @maiaos/client-core lint
pnpm --filter @maiaos/client-core typecheck
pnpm --filter @maiaos/client-core test
```

## Documentation

- [Desktop and mobile client architecture](../../docs/clients/architecture.md)
- [`ARCHITECTURE.md`](../../ARCHITECTURE.md)

## License

No license has been published yet. All rights reserved.
