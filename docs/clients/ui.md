# Maia Desktop and mobile UI

Status: user-approved target, not implemented. The mounted shell differs:
routed pages in one app shell from the Pencil core frames (Home, Workspace,
Project, Session, attention, all Sessions, Nodes, Get started, settings and
voice), with the scope switcher, quick navigation chips and the command dock
([decision](../decisions.md#d-091),
[current implementation](./architecture.md#current-implementation)).
Exposing coordinator chats needs R3 owner and history admission; the UI ships
with R9/R9a. Worker and ordinary Sessions do not get chats in this shell: the
work panel hosts a cockpit and any Session opens there as a focused detail
([decision](../decisions.md#d-079)).

This document owns the app layout, scope switching and exposed conversations.
The [presentation runtime](./presentation-runtime.md) owns rendering and data
contracts; the [client architecture](./architecture.md) owns platform and
authority boundaries. Why one coordinator chat per scope:
[decision](../decisions.md#d-053).

## One coordinator, one work panel

The interface has three parts:

1. **Top-left scope switcher:** select Maia, a Workspace or a Project.
2. **Left: coordinator chat:** exactly one visible coordinator conversation.
3. **Right: scoped work:** workers, results, approvals and on-demand inspection.

There is one canonical Maia conversation, one per Workspace and one per Project.
Switching scope restores that coordinator's existing history; it never creates
another chat. Text and optional voice address only the selected coordinator.
Users manage workers directly in the work panel, not through worker chats.

There is no permanent navigation sidebar, conversation directory, worker chat,
mandatory canvas or set of top-level feature pages. Settings and details open on
demand without replacing the coordinator conversation.

## Desktop

```text
+-------------------------------------------------------------------+
| [Backend v] Company A                                  [Settings] |
+-----------------------------------------+-------------------------+
| BACKEND COORDINATOR                     | WORK                    |
|                                         |                         |
| You                                     | API checks              |
| Check the API and update the docs.      | Running                 |
|                                         | [Inspect] [Manage]      |
| Backend                                 |                         |
| Both dispatched. I'll report back       | Documentation           |
| when something needs your attention.    | Running                 |
|                                         | [Inspect] [Manage]      |
|                                         |                         |
|                                         | Release                 |
|                                         | Needs approval          |
|                                         | [Review]                |
+-----------------------------------------+-------------------------+
| [Message Backend...         ] [Mic] [>] |                         |
+-----------------------------------------+-------------------------+
```

The chat stays on the left while a worker, result or approval opens on the
right. Inspecting an item never switches coordinators. Worker management uses
explicit controls; it never opens a second composer or a worker conversation.
Status labels come from Node observations, not the coordinator's claims. The
example states are illustrative.

## Top-left switcher and Cmd+K

Clicking the scope name or pressing **Cmd+K** opens the same searchable
launcher: one selector, one result model. It selects a scope, opens a Session
of the current scope as a focused detail, or runs a command from the one
command registry ([decision](../decisions.md#d-079)); a leading `>` searches
commands alone. Nothing it opens mutates without the command's own
confirmation.

```text
          +----------------------------------------+
          | Search Maia, Workspaces, Projects...   |
          +----------------------------------------+
          | RECENT                                 |
          | > Backend       Project / Company A    |
          |   Company A     Workspace              |
          |   Maia          Personal coordinator   |
          |                                        |
          | PROJECTS                               |
          |   Frontend      Project / Company A    |
          |   Website       Project / Company B    |
          +----------------------------------------+
          | Up/Down: move  Enter: open  Esc: close |
          +----------------------------------------+
```

- Search and recents hold only authorized, bounded results. A recent entry is
  not proof of access; stale or revoked entries cannot open a scope.
- Show the kind and parent Workspace so duplicate Project names are clear. Bind
  selection to exact Node and owner IDs, never display names.
- Selecting an entry switches both the coordinator chat and the scoped work.
  Loading or denial never shows one scope's chat beside another's controls.
- Arrow keys move, Enter selects, Escape closes without switching and restores
  focus. Support touch, keyboard and screen readers.
- Opening or searching the launcher, or reopening history, makes no model call,
  starts no worker and creates no Session. Missing owner or history support is
  visibly unavailable, never simulated with a synthetic Project or local chat
  store.

## Mobile

The scope switcher stays at the top left. Chat is the main surface; **Work** opens
the right panel as a sheet or focused overlay. No bottom navigation bar or
separate mobile information architecture.

```text
+--------------------------------+
| [Backend v] Company A   [Work] |
+--------------------------------+
| BACKEND COORDINATOR            |
|                                |
| You                            |
| Check the API and update docs. |
|                                |
| Backend                        |
| Both dispatched.               |
|                                |
+--------------------------------+
| [Message...        ] [Mic] [>] |
+--------------------------------+
```

```text
+--------------------------------+
| WORK / BACKEND          [Close]|
+--------------------------------+
| API checks             Running |
| [Inspect] [Manage]             |
|                                |
| Documentation          Running |
| [Inspect] [Manage]             |
|                                |
| Release          Needs approval|
| [Review]                       |
+--------------------------------+
```

Tapping the switcher opens the same choices as a sheet. Closing Work returns to
the same coordinator, history and draft. Never squeeze Desktop columns into a
narrow viewport. Settings open on demand, not as a second navigation rail.

## Scope, state and safety

- Each coordinator keeps its own Node-owned history. Keep a separate draft per
  exact scope on the current client; never move draft text to the new
  coordinator or persist it as shared memory without an admitted policy.
- Switching scope fences late messages, presentation updates and media from the
  old selection. Old capture and playback stop; the microphone for the new scope
  starts only on explicit activation. Submitted work keeps its identity and
  continues.
- Desktop and mobile can select different coordinators at once. They share
  permitted durable history, not selection, drafts, microphones or playback.
- The work panel shows the selected scope's authorized work. Selecting Maia or a
  Workspace grants no access to descendant workers, and human inspection rights
  never flow into the coordinator's context.
- Worker controls and approvals keep exact targets, revisions, trusted
  confirmation and receipts. Switching scope never retargets a pending action.
  Unknown outcomes stay recoverable under their original identity and are never
  replayed as new work.
- Show loading, empty, denied, offline, stale, AI-unavailable and error states
  honestly. Manual controls stay available during model outages where Node
  supports them; nothing optimistic replaces missing permission.
- Required approvals, failures and uncertain outcomes stay discoverable without
  forcing the work panel open. Useful updates may appear in chat; speech is
  opt-in and local to the initiating client
  ([feedback policy](../maia-swarm/architecture.md#journal-driven-acknowledgements-and-feedback)).
- One exposed coordinator chat per scope deletes, merges or reparents no Session,
  history or worker, and removes no Node, SDK or CLI capability for ordinary
  Sessions.
- Reuse the json-render catalog, authored trusted controls, client-core Effect
  services and public SDK transports. No parallel chat backend, client-owned
  worker manager or model-driven navigation. Knowledge, Skill, rule or
  configuration inspection uses the right-side detail surface, not another menu
  or chat. The [view-to-SDK inventory](./presentation-runtime.md#view-to-sdk-and-input-output-inventory)
  maps capabilities; it is not a menu.

## Acceptance for implementation

- Exactly one coordinator chat per Maia, Workspace and Project scope; launcher
  Session entries open the focused detail in the work panel, never a second
  chat.
- Top-left click and Cmd+K open the same selector. Test search, recents,
  duplicate names, zero results, keyboard and screen-reader use, and revoked
  access.
- Selecting a scope restores its exact history and matching work panel. Test
  rapid switching, denied or loading history, late results and independent
  client selections.
- Worker inspection and controls stay on the right or in the mobile Work sheet;
  they never replace the coordinator or create a worker chat.
- Drafts, old voice callbacks, pending confirmations and uncertain receipts never
  leak or move across scope switches. Reopening never duplicates submitted work.
- Compact layouts, the software keyboard, accessible overlays and focus return
  keep the same model without permanent sidebars or hidden required outcomes.
- Test AI outage, offline and stale state, reconnect and UI closure without
  inventing health, bypassing confirmation or stopping admitted Node work.
  Native and mobile claims need platform evidence.
