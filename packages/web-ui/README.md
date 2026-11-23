# @maiaos/web-ui

Shared web screens for Maia OS: an app shell and the Agents, Routines and
Interactions lists, rendered over
[`@maiaos/client-core`](../client-core/README.md) records for any host that
supplies an [`@maiaos/sdk`](../sdk/README.md) transport. The local web panel,
[`@maiaos/panel`](../../apps/panel/README.md), is its first host (D-278).

**Status: Source candidate.** The package is private and unpublished. Its
screens read records over the Node's operations that exist today and show
`Not on this Node yet` for the ones the Node does not serve.

## Host contract

The host passes one `MaiaHost` provider a `MaiaTransport` and a Node label.
The package never picks a transport, holds a credential or writes business
state to storage. It imports only `react`, `react-dom`, `effect`,
`@maiaos/client-core`, `@maiaos/sdk` and `@vllnt/ui-core`, and no server,
native or framework module. A test scans `src` and fails on any other import.

```tsx
import { AppShell, MaiaHost } from "@maiaos/web-ui";
import "@maiaos/web-ui/styles.css";

<MaiaHost
  identity={{ label: "This Node" }}
  references={{ agents: ["#386"], routines: ["#386"] }}
  transport={transport}
>
  <AppShell />
</MaiaHost>;
```

`references` holds the issue numbers a host tracks each missing Node request
under. The package holds none.

## Entry points

| Entry point    | Responsibility                                                                    |
| -------------- | --------------------------------------------------------------------------------- |
| `.`            | `MaiaHost`, `AppShell` and the host types                                         |
| `./styles.css` | The panel's CSS, whose colors, spacing, radii and type come from `@vllnt/ui-core` |

## States

Every list shows only what the Node answered:

| State         | What the screen shows                                                               |
| ------------- | ----------------------------------------------------------------------------------- |
| loading       | `Loading agents…`, no rows                                                          |
| available     | The rows, or an empty-state line when the Node holds none                           |
| truncated     | A note that the list shows the first records of a longer one                        |
| `unavailable` | `Not on this Node yet`, naming the runtime request the host passed in, and no rows  |
| `denied`      | `Not allowed`, and no rows                                                          |
| `offline`     | `Node not answering`, and no rows                                                   |
| reloaded      | A short notice with the reason the list read again                                  |
| skew          | `Reload to update` with a reload button, when the Node refuses the protocol version |

Each list reads the Node again every 30 seconds and shows no notice for it. The
`reloaded` notice appears when the Node restarted or the list lost its place.
`PENDING(#389)`: the Node serves the panel no observation stream yet, so the
timer stays until it does (`POLL_EVERY` in `src/records/use-records.ts`).

## Development

```sh
pnpm --filter @maiaos/web-ui test        # vitest, deterministic Effect layers
pnpm --filter @maiaos/web-ui typecheck
pnpm --filter @maiaos/web-ui lint
pnpm --filter @maiaos/web-ui build       # dist/ and dist/styles.css
```

Tests render static states with `react-dom/server` over a scripted transport.
The real-browser proof is the panel's Playwright suite.
