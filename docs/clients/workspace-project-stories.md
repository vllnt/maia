# Workspace and Project user stories

Status: **Planned** interaction acceptance (WP-xx) for slices R0–R9 and later
contracts. It adds navigation, dialog and CRUD failure cases to the
[portfolio stories](./portfolio-user-stories.md); it is not a second delivery
queue. **Source candidate** client today (`apps/client/src`): the left sidebar
holds a read-only browser (Workspace directory → Projects → Sessions → Session
details) built on the `presentation.*` reads, plus an "Execution focus" list
that switches execution context through legacy `workspace.select`; the center
holds the conversation; a toggleable right inspector shows Project and
execution-context details (from `workspace.context.show`) and a local
Automations demo. There is no create, rename, move or
archive UI.

## Model and rules

- Terms and scenario: the [shared model](./portfolio-user-stories.md#shared-model).
  IDs and relationships come from Node, never from labels or paths.
- Layout: left navigation, center conversation with its exact scope, right
  details. On compact screens the side panels are dismissible and the
  conversation stays reachable.
- Organization navigation never uses execution `workspace.membership.attach` or
  `workspace.select`.
- A story that mentions removal, archive, move or extended editing does not
  authorize it; each needs its own lifecycle contract.

Every story follows the
[portfolio story rules](./portfolio-user-stories.md#rules-for-every-story) and
these interaction rules:

1. Cancel has no effect; duplicate clicks never duplicate work; unknown outcomes
   reconcile the original identity before any retry.
2. Loading, empty, denied, unavailable, stale, offline and failure states are
   distinct. Drafts survive where safe; stale data is never shown as current; a
   pending confirmation never retargets.
3. Keyboard, touch, visible focus, accessible names, readable errors and focus
   restoration work on wide and compact layouts, with no horizontal overflow at
   320 px. Dialogs trap focus and close with Close and Escape or back.
4. Labels are Node names; a missing name shows a labelled ID; duplicate names
   stay distinguishable.
5. Lists and searches are bounded, paginated and authorization-filtered.
6. Done means protocol, SDK, Node and CLI parity before client exposure,
   failure-path tests, rendered accessibility checks and independent review.

## Exception: local Automations demo

The inspector's Automations section is a labelled demo, not a capability
([decision](../decisions.md#d-055)). It takes a bounded name,
instruction and schedule text and shows synthetic rows; nothing runs or
persists, and there is no SDK operation, timer or schedule parser. Entries are
keyed by exact scope; an inaccessible scope gets no samples or create action.
Real routines are PF-16 (R8).

## A. Discover and create

### WP-01 — First Workspace experience

As a new user, I see my current Workspace and the next available action without
learning IDs. "No Workspace", "context unavailable" and a connection problem
look different. Creation is offered only when admitted; no fixtures or arbitrary
Project selection.

### WP-02 — Create a Workspace

As a user, I name and create a Workspace. Input survives validation errors; the
preview says whether active scope changes; no Projects attach implicitly; the
receipt names the new Workspace; a lost response creates at most one.
**Uses:** `container.create.preview` and `.confirm`.

### WP-03 — Register a Project

As a user, I register an existing repository as a Project without copying or
changing files. Node returns exact Project and repository IDs; invalid or
already-registered targets are explained, never duplicated; registration is
clearly not cloning or moving files. The normalized registration and any initial
Workspace relationship show before confirmation. **Needs:** a preview and
confirmation path; today `project.register` (CLI `maia project register`) commits
directly.

### WP-04 — Create a new repository-backed Project

As a user, I start a new Project in a chosen location. The preview shows
filesystem effects; existing content is never overwritten; partial failure is
reported with a recovery action; no falsely ready Project remains. **Needs:** a
separately admitted Node filesystem capability.

### WP-05 — Move an existing Project to a Workspace (later)

As a user, I reorganize a Project without changing its identity or files. A move
grants no execution access; concurrent revisions are handled; no multi-Workspace
membership or orphan. **Needs:** a new organization-association contract, not
`workspace.membership.attach`.

### WP-06 — Attach another repository

As a user, I attach an admitted repository for multi-repository work. Repository
identity is distinct from checkout and location; no implicit Project merge, Git
mutation or focus change. **Uses:** repository attachment schemas, after a
surface-exposure check.

## B. Read and update

### WP-07 — Read Workspace details

As a user, I see a Workspace's name, members, focus and freshness. Only
authorized Node data; IDs and revisions sit in labelled details; refresh never
discards drafts.

### WP-08 — Read Project details

As a user, I see one Project view with identity, repositories, context and
related work. Selecting details never changes assistant scope; no fake files,
tasks, chats, health or empty tabs.

### WP-09 — Rename or edit a Workspace

As a user, I correct a Workspace without recreating it. A stale revision shows
server values next to my draft and never overwrites concurrent edits; Escape
restores the record. **Uses:** `container.rename.preview` and `.confirm`; other
fields need their own policy.

### WP-10 — Rename or edit a Project

As a user, I rename a Project and keep its repositories and history. A rename is
not a folder or Git operation; unknown fields are rejected. **Uses:**
`project.rename.preview` and `.confirm` once R0 closes their acceptance.

### WP-11 — Maintain Project context

As a user, I read and record Project context notes. Node bounds and provenance
apply; a running Session's context is never rewritten; record, list and show
imply no edit or delete. **Uses:** `project.context.record`, `.list`, `.show`.

### WP-12 — Update repository configuration or location

As a user, I repair a moved repository without losing the Project. Relinking is
not moving files or creating a checkout; stale execution authority is never
reused; active resources reconcile before a conflicting change; a failed repair
leaves a truthful unavailable state. **Needs:** its own admitted operation.

### WP-13 — Remove an organizational association (later)

As a user, I remove outdated organization without deleting work: no orphan
Project, no implicit loss of repository grants. **Needs:** lifecycle policy
after WP-05 and WP-23.

## C. Navigation and conversation scope

### WP-14 — Browse and search Workspaces

As a user, I find a Workspace by name and inspect it before switching. Browsing
never retargets work; an empty search offers to clear filters. Today the browser
lists Workspaces but has no search.

### WP-15 — Switch active Workspace

As a user, I change working context on purpose. Old requests, callbacks, media
and previews are fenced; drafts stay per scope; a failure never claims the new
Workspace is active; running work keeps its identities. **Needs:** R1 per-client
selection. Organization navigation never uses `workspace.select`, which keeps its
execution meaning.

### WP-16 — Navigate Projects inside a Workspace

As a user, I browse a Workspace's Projects and choose where the conversation
acts. Detail selection and command target are distinct and grant nothing;
current focus is announced per client; navigation never retargets a pending
confirmation, worker or media request.

### WP-17 — Switch repository focus within a Project

As a user, I pick the exact repository in a multi-repository Project. Focus is
never inferred from the last clicked file; WP-15 fencing applies; there is no
"all repositories" target.

### WP-18 — Open details without losing conversation

As a user, I read details while my conversation and draft stay visible. Panel
navigation never remounts the conversation, clears drafts, reconnects voice or
changes Node focus.

### WP-19 — Resize and move between form factors

As a user, I keep my context and draft when the window resizes or the device
rotates. Resizing changes presentation only; media never restarts; both drawers
never open at once.

### WP-20 — Find and reopen scoped conversations

As a user, I find earlier conversations in a Workspace or a Project and continue
the right one. An empty Workspace can hold several ordinary conversations
without a Project or coordinator. Reopening never activates a worker or restores
an archived Session; a queued request is never shown as an answer; navigation
or delegation never moves a conversation. Today the browser lists Project-owned
Sessions only. **Needs:** R3 owner-aware Session operations (PF-03, PF-22,
DF-22).

### WP-21 — Start a conversation in explicit scope

As a user, I start an ordinary conversation in an exact Workspace or Project
without configuring a coordinator. A Workspace conversation needs no Project,
repository or Execution Environment; the owner shows before creation; two
creates give two Sessions and an exact retry returns the original; creation has
no worker, provider or file effect. Voice never bypasses confirmation.
**Needs:** the
[Session ownership contract](../reference/contracts.md#ordinary-workspace-session-ownership)
and R3.

### WP-22 — Navigate from search, notifications, and links

As a user, a link opens the exact Project or Workspace without changing runtime
authority. Unknown, removed or denied targets fail safely; back restores the
previous view and focus. **Needs:** an admitted link format.

## D. Lifecycle and recovery

### WP-23 — Archive and restore a Project or Workspace

As a user, I hide inactive work reversibly. History, files and identity are
kept; active-resource conflicts block; restore never resumes agents or moves
focus. **Needs:** archive and restore contracts. Permanent deletion is out of
scope.

### WP-24 — Recover from concurrent edits and stale context

As a user, I resolve conflicts without losing my intent. The local draft stays
separate from server state; refresh invalidates old previews; a stale mutation is
never retried with a new key.

### WP-25 — Recover an interrupted mutation

As a user, I learn whether an action succeeded after a disconnect. The original
command identity is kept privately and its receipt checked before any retry;
pending, succeeded, rejected and unknown are reported accurately. No recovery
state in browser storage with credentials.

### WP-26 — Operate with limited permissions or offline

As a user, I see what I may do and how to regain access. Unavailable actions are
disabled with a reason; denial differs from a disconnected Node; cached data is
visibly stale; no queued offline mutations.

### WP-27 — Verify changes and undo where supported

As a user, I get a short receipt-backed result and a safe way back. Undo appears
only when a real inverse operation exists, with fresh confirmation; no
decorative undo toast.

## Delivery and verification

| Slice                            | Stories                                                    |
| -------------------------------- | ---------------------------------------------------------- |
| R0 acceptance, then R9 client    | WP-02, WP-09, WP-10                                        |
| R1/R9 reads and isolation        | WP-01, WP-07, WP-08, WP-14–WP-19, WP-24–WP-26              |
| R3 conversations                 | WP-20–WP-22                                                |
| R4 context                       | WP-11                                                      |
| Not mapped to a slice yet        | WP-03, WP-06, WP-12 (existing registration and attachment) |
| Later contracts, not first slice | WP-04, WP-05, WP-13, WP-23, WP-27                          |

Test each delivered story with ready and unavailable contexts; mutations also
cover denied, stale, duplicate, expired, interrupted and reconciled cases.
Compare two Workspace/Project pairs for isolation and stale callbacks. Render
wide and 320/390 px views with long, duplicate, empty and paged lists, both
appearances, keyboard-only use and accessibility scans. Renderer tests use
labelled inert fixtures; native transport and the real Node qualify separately.
