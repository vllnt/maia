# Modular workspace layout

> **Status:** unimplemented production proposal. The static Pencil canvas does
> not demonstrate runtime pane behavior. No public operation, persistence format,
> dependency or runtime integration is admitted by this document.

## Recommendation

Use a small **tiling workbench**, not an unrestricted desktop inside the app.
Chat, Files, Browser, Work and inspection are views that can occupy tabbed pane
groups. Split a group horizontally or vertically, move a tab between groups,
resize, focus, zoom and close a view. Keep the existing quiet black/white shell,
semantic status colors and equal-height bars.

The default remains coordinator chat beside scoped work. Alternative layouts
change where views appear, not which coordinator receives a message. One exposed
coordinator conversation per selected scope remains the rule; movable panes do
not introduce worker chats or arbitrary Session pickers.

Start with three named layouts, rather than a large configuration system:

- **Focus:** chat, with Work available on demand.
- **Research:** Files beside Browser, with Chat retained as a tab.
- **Review:** Chat beside Work. A dedicated artifact/diff view remains proposed.

On a narrow screen, show one focused pane and an accessible pane/tab switcher.
Retain the desktop split tree rather than squeezing all columns onto a phone or
rewriting the user's desktop arrangement. Closing a view never stops Node work.

## Current design boundary

The Factory alpha Pencil canvas is a static design. It does not establish
movable panes, persisted layouts or production bindings.

This proposal remains available for a separately authorized production slice.
If admitted, extend the existing client owner below rather than copying the old
prototype or introducing a second layout engine.

## Reuse the existing owner

The retained client candidate already has the relevant foundation:

- `apps/client/src/features/workspace/workspace-pane-model.ts`: recursive binary
  splits, tab moves/reordering, resize, focus, maximize and collapse; four panes,
  sixteen tabs, minimum sibling weight 0.2; a version-2 JSON snapshot.
- Its colocated tests cover bounded identities, navigation, split/drop behavior
  and pane collapse. The current tab kinds are `agent`, `diff` and `terminal`, not
  the proposed Chat/Files/Browser catalog.
- `workspace-pane-interaction-machine.ts` and the pane drag adapters own existing
  pointer interaction. Reuse their boundary; do not add another gesture manager.
- The current app route does not mount this retained workbench candidate. Source
  presence is not product delivery; see the [client README](../../apps/client/README.md).

Extend this model and its renderer registration in the production slice. Do not
copy the retained model into a second production engine. The current snapshot is
an **observation**, not an import/authorization contract: its terminal tabs include
bindings. An agent must not round-trip those bindings into mutation authority.

## Separate three things

| Concern                                              | Owner                                 | Layout changes may do                          |
| ---------------------------------------------------- | ------------------------------------- | ---------------------------------------------- |
| Geometry, tabs, focus and zoom                       | Client presentation model             | Rearrange existing authorized views            |
| View binding and scope                               | Validated projection/context boundary | Preserve the existing exact binding            |
| Tasks, sessions, terminals, permissions and receipts | Maia Node                             | Nothing; use the separately admitted operation |

A view has a stable identity independent of its pane. Moving a Files tab keeps
its selection; moving Chat keeps its exact history and draft. A pane is a place
to display a view, not a worker, process, Session or permission grant.

A proposed browser pane is a renderer capability with its own isolation
requirements, not an arbitrary URL or iframe supplied by layout JSON. The
current HTML experiment has no browser pane. Real web navigation, file reads
and terminal input remain separate SDK/platform capabilities; they are not
implied by a pane kind.

## Future production JSON shape

This illustrates a proposed **presentation-only** tree document, not an SDK
request or an accepted input to the current HTML experiment. View IDs would
refer to an already validated view registry; bindings and content do not live
here.

```json
{
  "version": 1,
  "expectedRevision": 7,
  "focusedPaneId": "pane-chat",
  "zoomedPaneId": null,
  "root": {
    "kind": "split",
    "splitId": "split-main",
    "axis": "horizontal",
    "weights": [0.6, 0.4],
    "children": [
      {
        "kind": "pane",
        "paneId": "pane-chat",
        "tabIds": ["view-chat"],
        "activeTabId": "view-chat"
      },
      {
        "kind": "split",
        "splitId": "split-reference",
        "axis": "vertical",
        "weights": [0.5, 0.5],
        "children": [
          {
            "kind": "pane",
            "paneId": "pane-files",
            "tabIds": ["view-files", "view-artifact"],
            "activeTabId": "view-files"
          },
          {
            "kind": "pane",
            "paneId": "pane-browser",
            "tabIds": ["view-browser", "view-work"],
            "activeTabId": "view-browser"
          }
        ]
      }
    ]
  }
}
```

Validation is atomic: reject the whole proposal and retain the last valid layout
on a stale revision, unknown field/view, duplicate ID, invalid active tab,
non-finite weight or exceeded bound. Preserve the existing four-pane/sixteen-tab
limits; a binary tree with four leaves needs at most seven nodes and depth three.
Bound serialized input size before parsing. Weights must sum to one and respect
minimum pane sizes; zoom/focus must identify a present pane. A smaller viewport
may project fewer visible panes without destroying the stored tree.

No scripts, raw HTML/CSS, component code, URLs, paths, scope changes, credentials,
worker commands, permission modes or confirmation answers are accepted here.
Static trusted renderers supply capabilities; adding a new view kind is an
explicit catalog/renderer change, not dynamic plugin loading.

## Human and agent controls

Both should use the same validated presentation actions, not DOM automation:

- Open an admitted view; focus a pane or tab.
- Move a view into another group or a new directional split.
- Reorder tabs; resize a split; zoom and restore.
- Close a view; collapse an empty group; restore a named layout.
- Inspect the current layout and preview a proposed replacement.

An agent proposal addresses an exact live client, selected-scope generation and
layout revision. It cannot steal focus while the user is typing, hide a pending
confirmation or replace a pinned inspection. Show what will move before applying
it. A stale proposal never retries against the new selection automatically.

Human application is an explicit screen gesture. A future agent-accessible
cross-surface implementation needs protocol registry contracts, SDK bindings,
Node admission, CLI exposure and client acknowledgement before claiming success.
Do not add a direct agent-to-client socket or invent callable operation IDs in a
prompt. An unavailable client is unavailable, not a successfully changed layout.

Named layout templates can describe view slots and geometry without persisting
runtime identifiers, drafts or credentials. This proposal does not implement
saving, cross-device synchronization or a `.maia` configuration schema.

### Keyboard and touch

Keep F6/Shift+F6 region navigation and the scope launcher. Add visible menu
alternatives for every drag action: Move to pane, Split right/down, Resize, Focus,
Zoom and Close view. Tab-strip arrow keys change tabs; shortcuts must not capture
text input or browser/OS reservations. Escape cancels a drag or proposal without
mutating the prior layout. Closing a pane restores focus to a surviving view.

## Reference comparison

Reviewed public documentation, not authenticated applications or installed native
clients. VS Code and Muse/Allume documentation images were inspected; that is not
interactive product qualification. Sources were checked on 2026-09-21.

| Reference                                                                                                                                                    | Useful pattern                                                                                                                     | Limit / what not to copy                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [VS Code custom layout](https://code.visualstudio.com/docs/configure/custom-layout)                                                                          | Tabbed editor groups, directional splits, movable views, keyboard commands, zoom                                                   | Avoid the full extension/workbench framework and permanent visual density                                                                                       |
| [Cursor layouts](https://cursor.com/changelog/2-3)                                                                                                           | Named activity layouts and explicit focus; its release notes also document focus-stealing bugs                                     | Layout mode must not silently grant agent autonomy                                                                                                              |
| [Claude Code Desktop](https://code.claude.com/docs/en/desktop)                                                                                               | Drag-and-drop pane layout combining conversation, files, browser, terminal and diff                                                | Multiple agent/session chats and computer-use permissions are not Maia navigation defaults                                                                      |
| [Claude artifacts](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)                                                  | Substantial output has a dedicated adjacent view, separate from the conversation                                                   | Do not treat generated applications or code execution as harmless layout                                                                                        |
| [ChatGPT canvas](https://help.openai.com/en/articles/9930697-what-is-the-canvas-feature-in-chatgpt-and-how-do-i-use-it)                                      | Conversation plus a focused working document is the relevant comparison                                                            | Current help extraction was incomplete; no pane/JSON API claim is made                                                                                          |
| [Person8 desktop](https://docs.x.ai/grok-bot/get-started), [overview](https://docs.x.ai/grok-bot/overview)                                                  | Messaging a persistent agent while execution has a separate lifetime                                                               | Official macOS/Windows desktop apps are documented; this is not evidence of a general tiling or layout-JSON API. Do not copy its cloud VM authority into a view |
| [othertool1](https://github.com/othertool1/othertool1/wiki/Getting-Started)                                                                                                    | Session/window/pane hierarchy, split/resize/zoom, detach independent of running programs                                           | A terminal pane owns a process there; a Maia view must not inherit kill/input semantics                                                                         |
| [Tool1 concepts](https://tool1.dev/docs/concepts/), [automation](https://tool1.dev/docs/agent-automation/), [socket API](https://tool1.dev/docs/socket-api/) | Explicit workspace/tab/pane identities; inspect/export/apply layouts; layout, pane I/O and agent lifecycle are separate primitives | Do not adopt its socket, shell authority or assumption that a pane is a terminal                                                                                |
| [Omarchy navigation](https://omarchy.org/manual/navigation/)                                                                                                 | Predictable tiling, swap/focus/resize commands and quick zoom                                                                      | OS window management is not an application protocol; support pointer/touch alternatives                                                                         |
| [Meta Muse](https://ai.meta.com/muse/)                                                                                                                       | A potentially intended AI desktop reference                                                                                        | The name is ambiguous and landing-page extraction did not expose enough interface detail to qualify its pane behavior                                           |
| [Muse/Allume for Mac](https://allume.com/memos/2022-03-muse-for-mac/), [rename](https://allume.com/memos/2026-07-allume-v4/)                                 | A different product: spatial boards, calm workspace context, native windows/tabs                                                   | Confirm which Muse was intended; nested freeform boards are not the initial Maia layout engine                                                                  |

## Delivery and proof

1. Validate that movable panes solve a real user need beyond the simpler
   conversation-and-work experiment. The retired pane HTML and historical runs
   do not qualify a new candidate.
2. If admitted, specify the bounded layout contract and extend the existing
   client pane model, renderer catalog and protocol-to-client delivery path.
3. Exercise pointer and keyboard movement, splits, resize, zoom, close/restore,
   stale and invalid input, narrow-screen projection, and unchanged scope and
   task authority. Review current-target screenshots and accessibility evidence.
4. Do not claim all possible layouts, native accessibility or a new backend from
   finite browser tests.
