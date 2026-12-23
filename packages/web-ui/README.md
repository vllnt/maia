# @maiaos/web-ui

Shared web screens for Maia OS: an app shell and the Agents, Sessions,
Routines, Interactions and Skills screens, rendered over
[`@maiaos/client-core`](../client-core/README.md) records for any host that
supplies an [`@maiaos/sdk`](../sdk/README.md) transport. The local web panel,
[`@maiaos/panel`](../../apps/panel/README.md), is its first host (D-278).

**Status: Source candidate.** The package is private and unpublished. Its
screens read records over the Node's operations that exist today and show
`Not on this Node yet` for the ones the Node does not serve.

## Host contract

The host passes one `MaiaHost` provider a `MaiaTransport` and a fallback Node
label. The package never picks a transport, holds a credential or writes
business state to storage. It imports only `react`, `react-dom`, `effect`,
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

`identity.label` is what the shell shows and what a screen compares a Node name
with, such as the Routines import with a file's `host`. `MaiaHost` reads the
Node's own name once per transport with `node.status` (its `profile`) and gives
the screens that name. The host's label stands until the Node answers and
whenever it does not. A Node's name is a protocol identifier and holds no
space, so keep a space in the label (`This Node`): it then equals no name, and
a check against it refuses.

`references` holds the issue numbers a host tracks each missing Node request
under. The package holds none.

`changes` is optional: the Node's change feed over the host's own relay, any
value with `watchNodeChanges(instanceId)` (the `NodeChanges` type), such as the
SDK's `createBrowserNodeChangeSource` or `createShellNodeChangeSource`. With
it, the Sessions list reads again about half a second (`CHANGE_SETTLE`) after
the Node commits a change of a Session or a board task, and its 10 second
timer stays only as a net. It follows the instance `node.status` names and
opens the feed again with backoff after a failure. Without it, the list reads
on its timer alone.

`AppShell` takes one optional prop, `signOut: () => Promise<void>`. With it the
header shows a `Sign out` control that runs it once through `useCommand` and
stays disabled while it runs; without it the header shows none, so a host with
no sign-out is unchanged. The action ends the host's own session and handles
its own failures: the package holds no credential and makes no request for it.

A screen reads its host with `useHost()`:
`{ client, identity, reads, references, request, skewed }`. `client` is the
SDK's typed `LocalNodeClient` (the Promise client: the Effect client lives in
the SDK's `./node/effect` subpath, which the browser bundle may not import,
D-068) and `request` sends one operation the SDK has no typed method for yet
(see "Operations the SDK lacks"). Both run over the host's one transport, so a
refused protocol version raises the reload notice from either. A screen never
takes a transport.

## Entry points

| Entry point    | Responsibility                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------ |
| `.`            | `MaiaHost`, `useHost`, `AppShell` and the host types                                             |
| `./styles.css` | The panel's CSS and each feature area's CSS, whose values come from `@vllnt/ui-core` tokens only |

## Adding a screen

A screen belongs to one feature area: a folder `src/features/<area>/` with an
export-only `index.ts`, a `screens.ts` that exports
`screens: readonly ScreenEntry[]`, and a colocated test. Five areas exist:
`records` (Agents, Routines, Interactions), `routines`, `sessions`, `inbox` and
`skills`. `src/shell/registry.ts` composes the five lists in that order into the
shell's navigation; the shell, the address (`?screen=<id>`) and the history
need no edit.

```ts
// src/features/routines/list/screens.ts
import type { ScreenEntry } from "../../../screens/index.js";

import { RoutineRunsScreen } from "./runs.js";

export const screens: readonly ScreenEntry[] = [
  { id: "routine-runs", label: "Routine runs", screen: RoutineRunsScreen },
];
```

- `id` is the `screen` query parameter and is unique. An entry whose `id` an
  earlier area holds (`agents`, `routines`) replaces that screen and keeps its
  place in the navigation; any other `id` adds a screen at the end.
- `screen` is a component with no props. It takes everything from `useHost()`.
- Read lists with the capability states of `records/` (`RecordsPanel`,
  `Loading`, `FaultNotice`): loading, empty, `Not on this Node yet`,
  `Not allowed`, `Not found`, offline and the reload notice. No sample data in any state.
- Change state through `useCommand` or `usePreviewConfirm` from
  `src/command/index.ts`, never with a bare SDK call in a component.
- CSS goes in `src/features/<area>/<area>.css`, on the `@vllnt/ui-core` tokens
  only: no color of your own, no custom property the tokens do not declare.
  The build adds it after the panel's CSS, and `styles.test.ts` checks it.
- Import another scope through its `index.ts` only. The lint rules name each
  fix.
- A screen that takes over `agents` or `routines` keeps the label, the `<h1>`
  and the seeded names that the shared tests pin
  (`shell/shell.test.tsx`, `e2e/records.spec.ts`: the `Agents` and `Routines`
  links and headings, `Panel reviewer`, `Panel routine`). To change them,
  update those tests in the same pull request, with the app lead's leave.

**Do not edit `host/`, `shell/`, `records/`, `testing/` or the e2e harness files
(`apps/panel/e2e/test-node/{harness,relay,site,test-node,seed/areas,seed/seed}.ts`). Ask the
app lead.** A screen needs no change there: if it does, the core is missing a
hook, and the lead adds it for every area.

### One-shot reads

`readOnce(request)` from `src/host/index.ts` runs one bounded SDK read as an
Effect that fails with the screen's word for the failure (`denied`, `not_found`,
`offline` or `unavailable`). It has a deadline and aborts when interrupted. Pair it with
`useLoaded` from `src/records/index.ts`, which holds `loading`, `ready` or the
fault:

```tsx
const { client } = useHost();
const read = useMemo(
  () => readOnce((options) => client.listProjects({ limit: 20 }, options)),
  [client],
);
const projects = useLoaded(read); // loading | ready(value) | denied | not_found | offline | unavailable
```

Do not copy the private reads of `host/client.ts`; call `readOnce`.

### Operations the SDK lacks

`PENDING`: until the protocol registry and the SDK define an operation, a
screen sends it with `request(operation, options)` from `useHost()`.
`operation` is `{ method, parameters, result }`, and `result` is an Effect
`Schema` the caller must pass, so the screen gets typed data or a failure and
never an unchecked value; a result the schema rejects fails as
`invalid_response`. `options` is the `options` of `readOnce` or of a command's
`call`, as for a typed method. Remove each use when the SDK gains the method.

```tsx
const Goal = Schema.Struct({ goal: Schema.String });

const { request } = useHost();
const read = useMemo(
  () =>
    readOnce((options) =>
      request(
        { method: "goal.show", parameters: { sessionId }, result: Goal },
        options,
      ),
    ),
  [request, sessionId],
);
const goal = useLoaded(read); // ready({ goal }) | denied | not_found | offline | unavailable
```

A command passes `call.options` the same way:
`useCommand((input, call) => request({ method: "goal.set", parameters: { ...input, commandId: call.commandId }, result: Receipt }, call.options))`.

### Commands

```ts
const { client } = useHost();
const register = useCommand(
  (input: { name: string; rootPath: string }, { commandId, options }) =>
    client.registerProject(
      { commandId, expectedRevision: "0", ...input },
      options,
    ),
);
register.start(input); // a new command ID; sends once
register.retry(); // after a failure: the same command ID, a new message ID
register.state; // idle | running | done(receipt) | failed(reason, message?)
```

`state.status` is `idle`, `running`, `done` (with the SDK's `receipt`) or
`failed`. A failure names a `reason`:

| Reason        | Means                                                                                                                                                                                                                              |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `denied`      | The credential or role may not do this                                                                                                                                                                                             |
| `unavailable` | This Node does not offer the operation. `code` is `unsupported_method` (it lacks the method) or `command_not_implemented` (it names the method and has not built it)                                                               |
| `offline`     | No answer in 30 seconds, or a retryable refusal: the command may have run; `retry` is safe                                                                                                                                         |
| `conflict`    | The target changed or is gone, or a preview expired: read again, then start again                                                                                                                                                  |
| `invalid`     | The Node refused the input, by a code of the allow-list in `command/command/failure.ts` (a path, repository or routine schedule). `code` names why; the screen words it. `message` is the SDK's audited text, and absent otherwise |
| `unknown`     | Any other failure. `code` is the Node's code (`storage_failed`, `internal_error`) when there is one; a screen words the codes it knows                                                                                             |

Nothing retries on its own, and one request is in flight at a time: a second
`start` while one runs does nothing. A request in flight is not cancelled when
the screen unmounts, but the screen forgets its command ID: after a remount
the state is `idle`, and a `start` is a new command. So a mutation that is not
safe to run twice must disable its control while `running`, and the screen
stays mounted until the command ends. `usePreviewConfirm({ preview, confirm })`
runs the preview-then-confirm shape of a consequential operation under one
command ID: `start(input)` asks for the preview, the state holds it as the Node
returned it (`previewed`), and `confirm()` sends it back. A confirmation the
Node did not answer keeps the preview, and `retry` sends the same confirmation
again. A confirmation the Node refuses as `conflict` (the preview expired or
what it saw changed) drops the preview.

### Testing a screen

`scriptedReads(answerWith(script))` runs the real SDK client over a scripted
transport (`scriptedTransport(answerWith(script))` gives the bare transport),
so request validation and error classification run as in production. Script
any method by name, whether or not the SDK has a typed call for it yet:

```tsx
const { host, requests } = scriptedReads(
  answerWith({
    "routine.runs": [{ result: { items: [], method: "routine.runs" } }],
    "session.steer": () => ({ refusal: "role_denied" }),
  }),
);
render(<HostProvider value={host}>...</HostProvider>);
```

A method named in the script answers as scripted (the same reply, one reply per
call with the last repeating, or a function of the parameters and the call's
number); any other method refuses `unsupported_method`, as a Node without the
operation does. `requests` holds each request's method, message ID and
parameters. A test file that scripts methods by name is a `.test.tsx` file: the
repo's naming rule applies to property names in `.ts` files.

The browser proof runs on the panel's test Node (see the
[panel README](../../apps/panel/README.md)): `overrideMethod(page, method,
handler)` answers one method in place of the Node, and
`e2e/test-node/seed/seed-<area>.ts` seeds an area's records.

## Routines screens

`src/features/routines/` takes over the `routines` screen and adds three:

| Screen      | What a person does                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Routines    | Sees each Routine's state, schedule (cron or event), next fire, owning Agent, target and latest runs; pauses or resumes it    |
| Runs        | Sees the newest runs of every Routine or of one, read again every 10 seconds                                                  |
| New routine | Creates a cron or event Routine of a Project after the Node's preview                                                         |
| Import      | Reads portable routine files (`vllnt.routine/v1`) and their prompt files in the browser, and creates each one after a preview |

`PENDING(DF-E)`: `routine.runs` and event schedules go through
`host.request` in `operations.ts` until the SDK carries them.
`PENDING(#389)`: the Runs screen reads on a timer until the panel gets an
observation stream, then follows `routine.fire.recorded`.
`PENDING(DF-F)`: the named-Session target and the paused reason of an
archived or missing target follow row F's contract in one widened type
(`list-row.tsx`) until the SDK carries them.

## Inbox screen

`src/features/inbox/` adds the `inbox` screen: the requests that workers hold
open for a person and the texts Sessions posted for them to read
(MUSTREAD-1), newest first, and the answer or Mark read of each.

| Screen | What a person does                                                                                                                                                                                                                                                           |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inbox  | Reads each waiting request (its kind, the exact text it asks, who asked, where it runs, when it was asked and expires), then approves it, approves it for the Session, denies it with an optional reason, or answers a question; reads each must-read text and marks it read |

- The list reads `approval.list` (waiting requests, up to 50, newest first)
  every 10 seconds and at once after an answer. The Session that asked shows
  by its title (`session.show`), or by its identifier when the Node does not
  show it. A full page says the Node may hold more.
- Beside it, the list reads `inbox.list` (open items, up to 50) and keeps the
  `must_read` ones: a row shows the title, the Session that posted it and when.
  Opening one reads its Markdown with `inbox.show` and shows it as text, never
  as HTML. **Mark read** is `inbox.settle` through `useCommand`, at the
  revision read: the Node refuses it when the item changed or was already
  read, and the screen says so, turns Mark read off and reads the list again.
  A failed `inbox.list` keeps the requests and says the texts may be missing.
- `AppShell` mounts `InboxWatch` around every screen. It reads `approval.list`
  once for the whole panel, so the Inbox and the notifications below share one
  read, and a new request notifies while any screen is open.
- A request's detail reads `approval.show` once, when it opens.
- An answer is `approval.respond` through `useCommand`: the operation has no
  preview, so the digest of the request the person read binds the answer. A
  retry after a lost reply keeps the command ID and the Node records the
  answer once.
- The Node refuses an answer to a request that was settled, expired or changed
  while it was open (`approval_closed`, `approval_expired`,
  `approval_request_changed`). The screen says so in words and reads the
  request again; it never shows the answer as recorded.

- A request the Node starts to hold shows one browser notification. The first
  read only records what is waiting, so the requests that waited before the
  panel looked do not notify, and a request notifies once, even if it leaves
  the list and returns. The notification carries ids and no text: a fixed title
  (`A request waits in the Inbox`), the request's identifier as its `tag` (so
  several tabs show one) and as its `data`, and no body. A click focuses the
  window and opens that request in the Inbox.
- The Inbox shows `Turn on notifications` while the browser's permission is
  `default`; the browser is asked from that click and no other. When the
  browser refuses, it says notifications are off in the browser's settings.
  When they are on, or the browser has no Notification API, it shows nothing.
  The browser API is the `BrowserNotifications` Effect service in
  `notifications/browser.ts`, and its layer is the one place that touches
  `Notification`.

`PENDING(#389)`: the list reads on a timer until the panel gets an observation
stream.

## Skills screen

`src/features/skills/` adds one screen, `skills`, scoped to one Workspace. A
Workspace key is a lowercase slug the person types: the Node has no operation
that lists keys yet, so the screen names that and checks the key against the
protocol's own rule before it asks.

| Step                       | State       | What the screen shows                                                                                                                                                   |
| -------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browse                     | live        | `skills.sync.show`: the pinned set, its source commit and revision, each skill with the files its pin holds, and how this Node's folder stands against it               |
| Roll back                  | live        | `skills.sync.preview`, then an explicit confirm, then the receipt, through `usePreviewConfirm`; a refused confirm shows the Node's reason and is never swallowed        |
| Sync a new set             | unavailable | Names what it needs: a Git commit's files reach the Node through `skills.sync.preview` with an apply change, and a browser cannot read a commit; the CLI has no command |
| Attach a skill to an Agent | unavailable | Names what it needs: a skills list on the Agent spec (SKL-1e)                                                                                                           |

A skill reads `In sync`, `Edited here` or `Added here` (this Node's folder
differs from the pin) or `Missing here` (the pin holds a skill this Node's
folder lacks), in words and never by color alone. With no pinned set the
screen says so. A Node without the three operations shows `Not on this Node
yet` and names them.

The Node never overwrites a local edit: it refuses to confirm a rollback while
any skill the earlier set would replace or remove differs from the pin. The
preview therefore lists every such skill as blocking, with the reason, and
offers `Preview again` in place of `Confirm rollback`; a confirm the Node
refuses because an edit appeared after the preview shows the Node's reason.

## States

Every list shows only what the Node answered:

| State         | What the screen shows                                                               |
| ------------- | ----------------------------------------------------------------------------------- |
| loading       | `Loading agents…`, no rows                                                          |
| available     | The rows, or an empty-state line when the Node holds none                           |
| truncated     | A note that the list shows the first records of a longer one                        |
| `unavailable` | `Not on this Node yet`, naming the runtime request the host passed in, and no rows  |
| `denied`      | `Not allowed`, and no rows                                                          |
| `not_found`   | `Not found`: the Node holds no such record, and no rows                             |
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
