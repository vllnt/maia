# Maia Desktop and mobile UI

> **Status:** user-approved UI target, not implemented or release-qualified.
> This document owns the app layout, scope switching and exposed conversations.
> [Presentation runtime](./presentation-runtime.md) owns rendering/data contracts;
> [client architecture](./architecture.md) owns platform and authority boundaries.

## One coordinator, one work panel

The interface has three parts:

1. **Top-left scope switcher:** select Maia, a Workspace or a Project.
2. **Left: coordinator chat:** exactly one visible coordinator conversation.
3. **Right: scoped work:** workers, results, approvals and on-demand inspection.

There is one canonical Maia conversation, one per Workspace and one per Project.
Switching scope restores that coordinator's existing history; it does not create
another chat. Text and optional voice address only the selected coordinator.
Users manage workers directly in the work panel, not through worker chats.

No permanent navigation sidebar, conversation directory, separate worker chat,
mandatory canvas or collection of top-level feature pages. Settings and details
open on demand without replacing the coordinator with another conversation.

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

The chat stays on the left while a worker, result or approval opens in the right
panel. Inspecting an item does not switch coordinators. Worker management uses
supported explicit controls; it never opens a second message composer or an
ongoing worker conversation. Status labels come from Node observations, not the
coordinator's claims. The example's states are illustrative, not runtime evidence.

## Top-left switcher and Cmd+K

Click the top-left scope name or press **Cmd+K** to open the same searchable
launcher. There is one selector and one result model, not separate navigation
systems. This launcher selects scope; it does not execute arbitrary commands.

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

- Search and recents contain only authorized, bounded results. A recent selection
  is not proof of continued access; stale or revoked entries cannot open a scope.
- Identify the kind and parent Workspace so duplicate Project names are clear.
  Bind selection to exact Node/owner identifiers, never display names alone.
- Selecting an entry explicitly switches both coordinator chat and scoped work.
  Loading or denial must not display one scope's chat beside another's controls.
- Arrow keys move the active result; Enter selects; Escape closes without switching
  and restores focus. Support touch, keyboard and screen-reader navigation.
- Merely opening/searching the launcher or reopening history makes no model call,
  starts no worker and creates no replacement Session. Missing owner/history support
  is visibly unavailable, not simulated with a synthetic Project or local chat store.

## Mobile

The same scope switcher stays at the top left. Chat is the main surface; **Work**
opens the right panel's equivalent as a sheet or focused overlay. There is no
bottom navigation bar or separate mobile information architecture.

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

Tapping the scope switcher opens the same searchable choices as a mobile sheet.
Closing Work returns to the same coordinator, history and draft. Touch layouts
must not squeeze Desktop columns into a narrow viewport. Settings remain reachable
on demand, not as a second persistent navigation rail.

## Scope, state and safety

- Each coordinator keeps its own Node-owned history. Preserve separate drafts per
  exact scope on the current client; never move draft text into the newly selected
  coordinator or persist it as shared memory without an admitted policy.
- Scope switching fences late messages, presentation updates and media from the old
  selection. Stop old capture/playback; microphone activation for the new target is
  explicit. Submitted work keeps its original identity and continues independently.
- Desktop and mobile can select different coordinators simultaneously. They share
  permitted durable history, not mutable selection, drafts, microphones or playback.
- The work panel shows the selected scope's authorized work and summaries. Maia or
  Workspace selection does not grant unrestricted access to descendant workers.
  Human inspection rights do not flow into the coordinator's context automatically.
- Worker controls and approvals retain exact targets, revisions, trusted confirmation
  and receipts. Switching scope never retargets a pending action. Unknown outcomes
  remain recoverable under the original identity; do not replay them as new work.
- Show loading, empty, denied, offline, stale, AI-unavailable and error states honestly.
  Keep manual controls available where Node supports them during model outages;
  offline or missing permissions cannot be replaced with optimistic authority.
- Required approvals, failures and uncertain outcomes stay discoverable without
  forcing the work panel open or interrupting every event. Useful updates can appear
  in chat; speech is opt-in and local to the initiating client. Follow the existing
  [feedback policy](../maia-swarm/architecture.md#journal-driven-acknowledgements-and-feedback).

## Modular layout exploration

The [modular workspace proposal](./workspace-layout.md) explores movable panes
and bounded JSON layouts; it is not implemented by the mounted client. The
static Pencil canvas documents the current Factory alpha UI without proving
runtime behavior. If panes are admitted later, layout cannot change
scope, create worker chats or grant runtime authority.

## Relationship to existing documents

This UI decision supersedes earlier canvas-first shells, permanent portfolio
sidebars, arbitrary Session pickers and direct worker/ordinary-Session chats as
Desktop/mobile navigation targets. The broader
[view-to-SDK inventory](./presentation-runtime.md#view-to-sdk-and-input-output-inventory)
is a capability map, not a menu or a requirement to mount every view. Existing
mounted UI evidence (a local, unpublished inventory) remains historical implementation
and regression evidence, not proof this layout is delivered.

One exposed coordinator chat per scope is a product-navigation decision. It does
not delete, merge or reparent existing Sessions, histories or workers, or remove
Node/SDK/CLI capabilities for ordinary Sessions. Canonical coordinator ownership
and history must be admitted by Node before this UI can expose them. No new public
operation, storage migration, dependency or runtime activation is authorized here.

Reuse the admitted json-render catalog, authored trusted controls, client-core
Effect services and public SDK/platform transports. Do not build a parallel chat
backend, client-owned worker manager or model-driven navigation service. Dedicated
knowledge, Skill, rule or configuration inspection can occupy the right-side detail
surface when needed; it does not require another permanent menu or another chat.

## Acceptance for implementation

- Exactly one coordinator chat is exposed per Maia/Workspace/Project scope; there
  are no worker or ordinary-Session chat entries in this product launcher.
- Top-left click and Cmd+K open the same selector. Verify search, recents, duplicate
  names, zero results, keyboard/screen-reader use and revoked-access handling.
- Selecting a scope restores its exact history and matching work panel. Test rapid
  switching, denied/loading history, late results and independent client selections.
- Worker inspection and direct controls stay on the right or in the mobile Work
  sheet. They neither replace the coordinator nor create a worker chat.
- Drafts, old voice callbacks, pending confirmation and uncertain receipts cannot
  leak or move across scope switches. Reopening never duplicates submitted work.
- Compact layouts, the software keyboard, accessible overlays and focus return
  preserve the same model without permanent sidebars or hidden required outcomes.
- Test AI outage, offline/stale state, reconnect and UI closure without inventing
  health, bypassing confirmation or stopping admitted Node work. Update superseded
  UI-specific journeys to this layout while retaining unaffected safety, SDK and
  lifecycle regression coverage. Native/mobile claims still need platform evidence.

These are acceptance requirements, not executed UI tests. Implementation follows
protocol -> SDK -> Node -> CLI -> applicable client projections; this document does
not make UI a prerequisite for Node or orchestration correctness.
