# Workspace and Project user stories

Status: **planned acceptance backlog**, not a claim that these flows ship. This document specifies the complete bounded Workspace/Project management and navigation experience requested for the three-pane client. It does not authorize new operations or enable release-disabled mutations.

## Product model and evidence boundary

- A Project identifies durable work and its registered repositories. A Workspace supplies the working context and admitted Project/repository memberships. Exact identities and relationships come from Maia Node, not names or filesystem guesses.
- Left: Workspace and Project navigation. Center: conversation and its exact scope. Right: selected Project/Workspace details and bounded content views. On compact screens, navigation and details are dismissible panels; conversation remains reachable.
- The current protocol contract in `packages/protocol/src/project-workspace/contract.ts` defines registration, reads, context records, repository attachment, membership attachment, selection, and context projection schemas. Schema existence does **not** establish release availability or Desktop transport exposure.
- Standalone Workspace creation, entity editing, removal, archive, and restore are requirements below, **not asserted existing operations**. Their exact lifecycle and operation contracts require design before implementation.
- Workspace membership attachment and selection release gates remain enforced. An unavailable operation must not become an enabled UI action because a story describes it.
- Existing managed text requests use preview, confirmation, and result checks. Streamed conversation and persistent conversation navigation are separate delivery dependencies, not simulated histories.

## Acceptance rules for every story

1. Node owns validation, policy, identifiers, revisions, persisted state, and receipts. Clients use public SDK operations and explicit platform transports only.
2. Consequential changes use preview → explicit confirmation → revision/idempotency checks → receipt. Cancel has no effect. Unknown outcomes reconcile the original identity before retry; duplicate clicks never create duplicate work.
3. Loading, empty, denied, unavailable, stale, offline, and failure states are distinct. Preserve editable drafts where safe; never present stale authority as current or silently retarget a pending confirmation.
4. Desktop and compact layouts support keyboard, touch, visible focus, meaningful accessible names, readable errors, and focus restoration. No horizontal overflow at 320px. Dialogs trap focus and dismiss with explicit Close and Escape/back where supported.
5. Labels use Node-provided names. Missing names display explicitly labelled identifiers, not hashes disguised as names. Duplicate names remain distinguishable.
6. All lists and searches are bounded and respect server pagination and authorization. Missing permissions never expose hidden entity names, paths, or content.
7. Completion requires protocol/SDK/Node/CLI parity before client exposure, deterministic failure-path tests, rendered interaction and accessibility checks, and independent review. No story is done from a screenshot alone.

## Explicit demo exception: scoped Automations

The Project and Workspace inspector now includes a local-only Automations demo,
not a shipped automation capability. It shows labelled synthetic running data and
accepts bounded name, instruction, and schedule-description text. Nothing executes
or persists; no cron parser, timer, SDK operation, or authority fallback exists.
Exact Workspace/Project scope keys isolate entries; inaccessible context has no
samples or create action. Real automation lifecycle and scheduling remain backlog
work requiring the normal protocol-first delivery and confirmation rules above.

## A. Discover and create

### WP-01 — First Workspace experience
**Story:** As a new user, I want to understand my current Workspace and the next available action so I can begin without learning runtime identifiers.
**Flow:** Open Maia → load Node context → see current Workspace, a genuine empty state, or a connection problem.
**Acceptance:** Explain the difference between no Workspace and unavailable context. Offer creation only when admitted; otherwise explain the supported next step. Do not use fixtures or select an arbitrary Project. Loading keeps a stable layout and disables scope-dependent actions.

### WP-02 — Create a Workspace
**Story:** As a user, I want to name and create a Workspace so I can organize a distinct working context.
**Flow:** Workspace navigation → Create Workspace → enter supported fields → review → confirm → view persisted result.
**Acceptance:** Validate name and any supported description against the future contract; retain input after validation errors. Preview explicitly states whether creation also changes active scope. Do not attach Projects implicitly. Receipt identifies the new Workspace; reopening reads it from Node. Duplicate submission and lost-response recovery create at most one Workspace.
**Dependency:** Dedicated creation semantics and admitted operation; do not assume repository attachment is equivalent.

### WP-03 — Register a Project
**Story:** As a user, I want to register an existing Project so Maia can work with it without copying or altering my files unexpectedly.
**Flow:** Projects → Add Project → choose an admitted repository/location through the platform capability → review normalized registration → confirm.
**Acceptance:** Node validates the target and returns exact Project/repository identities. Explain inaccessible, invalid, or already-registered targets; do not silently duplicate them. Explicitly distinguish registration from cloning, initialization, or moving files. Any initial Workspace relationship is shown before confirmation.
**Contract anchor:** Project registration schemas; current surface availability must be verified.

### WP-04 — Create a new repository-backed Project
**Story:** As a user, I want to start a new Project in a chosen location rather than register existing work.
**Flow:** Add Project → New → select supported template/location → preview filesystem effects → confirm.
**Acceptance:** Do not overwrite existing content. Explain disk/path/permission failures without exposing private paths to unauthorized clients. Rollback or partial success is reported with a recovery action. Registration occurs only with a valid result; never leave a falsely ready Project.
**Dependency:** Separately admitted Node filesystem/template capability. Not implied by registration; no new template framework is required.

### WP-05 — Add an existing Project to a Workspace
**Story:** As a user, I want an existing Project/repository available in a Workspace without duplicating its identity.
**Flow:** Workspace details → Add existing Project → choose authorized Project and repository → review membership → confirm.
**Acceptance:** Show exact membership and whether active focus changes. Reject duplicate/invalid relationships and the server membership bound. Existing Projects, files, and sessions are untouched. A gated attachment remains visibly unavailable.
**Contract anchor:** Membership attachment schemas; release gate remains authoritative.

### WP-06 — Attach another repository
**Story:** As a user, I want to attach an admitted repository to my working context so multi-repository work has explicit boundaries.
**Flow:** Workspace/Project details → Add repository → select location and relationship → preview → confirm.
**Acceptance:** Distinguish repository identity from checkout/location. Node validates ownership and relationship; no implicit Project merge, Git mutation, or focus change. Duplicate and inaccessible repository cases are actionable.
**Contract anchor:** Repository attachment schemas; exact relationship and exposed surface must be checked before implementation.

## B. Read and update

### WP-07 — Read Workspace details
**Story:** As a user, I want to inspect Workspace name, memberships, active focus, and freshness so I know what the assistant is using.
**Flow:** Open Workspace details in the right panel or compact inspector.
**Acceptance:** Display only authorized Node data. Keep common context readable; exact IDs/revisions belong in clearly labelled details. Show an honest explanation for no members or unavailable context. Refresh does not invent success or discard conversation drafts.

### WP-08 — Read Project details
**Story:** As a user, I want one useful Project page containing identity, repositories, context, and supported related work.
**Flow:** Select a Project → inspect its Project view.
**Acceptance:** Selecting details alone does not mutate active assistant scope. Distinguish selected detail from active focus. Each related item uses exact identity and authorized reads. Do not show fake files, tasks, chats, health, or empty decorative tabs.

### WP-09 — Rename or edit a Workspace
**Story:** As a user, I want to correct Workspace information without recreating it.
**Flow:** Workspace details → Edit → change supported fields → review before/after → confirm.
**Acceptance:** Preserve Workspace ID and relationships. Show stale-revision conflicts with server values and the unsaved draft; do not overwrite concurrent edits. Escape/cancel restores the prior displayed record. Name changes update every projection after authoritative refresh.
**Dependency:** Admitted update operation and field policy.

### WP-10 — Rename or edit a Project
**Story:** As a user, I want to update Project information while keeping repositories and history attached.
**Flow:** Project details → Edit → review changed fields → confirm.
**Acceptance:** Preserve Project identity, history, and memberships. Renaming is not a folder rename or Git operation. Validate supported fields only; reject unknown fields. Handle duplicate names without inventing uniqueness rules beyond the contract.
**Dependency:** Admitted update operation.

### WP-11 — Maintain Project context
**Story:** As a user, I want to read and record Project context so future work uses explicit, reviewable information.
**Flow:** Project page → Context → read entries → record supported note → review → confirm.
**Acceptance:** Enforce Node content/count bounds and authorization. Show persisted content and available provenance; never silently rewrite running session context. Existing record/list/show schemas do not imply note edit/delete. Corrections or replacement require explicit supported semantics.
**Contract anchor:** Project context record/list/show schemas.

### WP-12 — Update repository configuration or location
**Story:** As a user, I want to repair a moved or unavailable repository without losing its Project identity.
**Flow:** Repository details → supported repair/update → preview exact old/new target → confirm.
**Acceptance:** Distinguish relinking from moving files or creating a checkout. Validate new ownership/location on Node; do not reuse stale execution authority. Active resources must be reconciled before a conflicting change. Failed repair leaves a truthful unavailable state.
**Dependency:** Separate admitted operation; not a rename shortcut.

### WP-13 — Remove a Workspace membership
**Story:** As a user, I want to stop including a Project/repository in one Workspace without deleting the Project.
**Flow:** Membership details → Remove from Workspace → review impact → confirm.
**Acceptance:** Explain the effect on active focus and scoped sessions before mutation. No implicit replacement focus; require an explicit supported choice or empty state. Preserve Project/files/history and other Workspaces. Reconcile active confirmations and media safely.
**Dependency:** Admitted membership-removal operation and active-focus policy.

## C. Navigation and conversation scope

### WP-14 — Browse and search Workspaces
**Story:** As a user, I want to find a Workspace by its readable name and inspect it before switching.
**Flow:** Workspace navigation → bounded list/search → open details or choose Switch.
**Acceptance:** Current Workspace is identifiable. Search/list preserves authorization, pagination, and distinct duplicate names. Empty search offers clearing filters, not creation masquerading as a result. Browsing alone does not retarget active work.

### WP-15 — Switch active Workspace
**Story:** As a user, I want to change my working context deliberately without sending work to the wrong target.
**Flow:** Choose Workspace → review any consequential scope change → confirm when required → await authoritative context.
**Acceptance:** Fence old requests/callbacks, stop old scoped media, invalidate bound previews, and clearly separate drafts by scope. Keep navigation structure stable while showing pending state; stale content is not actionable. Failure does not claim the new Workspace is active. Existing runs remain attached to their original identities.
**Dependency:** Exact selection semantics must be verified; Project/repository focus selection is not assumed to support arbitrary Workspace switching.

### WP-16 — Navigate Projects inside a Workspace
**Story:** As a user, I want to browse my Workspace Projects and choose where the conversation acts.
**Flow:** Open navigation → choose Project/repository details → explicitly change active focus using the admitted action.
**Acceptance:** Detail selection and authority-changing focus selection are distinguishable. Current focus is announced accessibly. Only Node-reported memberships can be selected. When selection is release-disabled, explain the restriction instead of silently accepting a click.

### WP-17 — Switch repository focus within a Project
**Story:** As a user, I want to select the exact repository when a Project spans several repositories.
**Acceptance:** Show repository identity and any available readable label; never infer focus from the last clicked file. Apply the same stale-revision, confirmation, callback-fencing, and recovery rules as Workspace switching. No ambiguous “all repositories” mutation target.

### WP-18 — Open details without losing conversation
**Story:** As a user, I want to read Project/Workspace information while keeping my conversation and draft visible.
**Flow:** Open right-side view → switch Project/Workspace content → close/reopen.
**Acceptance:** Pure panel navigation does not remount the conversation, clear drafts, reconnect voice, or mutate Node focus. Keep a bounded view set. Compact panels have explicit Close, keyboard dismissal, focus restoration, and a reachable conversation beneath them.

### WP-19 — Resize and move between form factors
**Story:** As a user, I want the same context and draft when my window changes size or my device rotates.
**Acceptance:** Resize changes presentation only: retain draft, selected session, pending review identity, and active scope unless safety requires invalidation, which must be explained. Do not restart media or open both drawers. Maintain readable center width and honor system appearance independently of viewport width.

### WP-20 — Find and reopen scoped conversations
**Story:** As a user, I want to find prior conversations for a Project and continue the right one.
**Flow:** Project conversations → authorized bounded list → open exact conversation → load history → resume only if supported.
**Acceptance:** Distinguish durable Node history from ephemeral voice transcript. Never relabel a queued request as a completed answer. Preserve exact session/Project identity, pagination, and unavailable/archived states. A scope switch does not transplant one conversation into another Project.
**Dependency:** Supported history/session operations and client exposure; no synthetic conversation list.

### WP-21 — Start a conversation in explicit scope
**Story:** As a user, I want to start a conversation knowing which Workspace, Project, and repository it can use.
**Acceptance:** Show scope before the first consequential send. Surface only admitted session creation/start actions. Current managed preview/confirm/check-result controls remain honestly labelled until ordinary conversational delivery is supported. Voice cannot bypass text confirmation or authorization.

### WP-22 — Navigate from search, notifications, and links
**Story:** As a user, I want a link to open the exact Project or Workspace without silently changing runtime authority.
**Acceptance:** Resolve exact IDs through authorized reads; unknown, removed, or denied targets have safe error states. Opening details does not switch active scope automatically. Back/close restores the prior presentation and focus. Platform link handling stays outside feature logic.
**Dependency:** Explicit admitted link format and platform boundary; no new protocol format assumed.

## D. Lifecycle and recovery

### WP-23 — Archive and restore a Project or Workspace
**Story:** As a user, I want to hide inactive work reversibly and restore it later.
**Flow:** Details → Archive → preview exact target and active-work impact → confirm; Archived list → Restore.
**Acceptance:** Define lifecycle policy before implementation. Preserve history/files and identity; block or explicitly resolve active-resource conflicts. Archived items are excluded from ordinary pickers but discoverable when authorized. Restore does not silently resume agents or reassign active focus.
**Dependency:** Admitted archive/restore contracts. Permanent deletion is outside this backlog.

### WP-24 — Recover from concurrent edits and stale context
**Story:** As a user, I want to resolve conflicting changes without losing my intent or overwriting someone else's work.
**Acceptance:** Show current server revision and changed fields as authorized. Preserve a local draft separately from authoritative state. Refresh invalidates obsolete previews. Re-preview explicitly before resubmission; never retry a stale mutation with a new key automatically.

### WP-25 — Recover an interrupted mutation
**Story:** As a user, I want to know whether creation, update, attachment, or switching succeeded after connection loss.
**Acceptance:** Keep the original command/idempotency identity privately. Check its receipt before any retry. Report pending, succeeded, rejected, or unknown accurately; unknown is not retry-safe. Persist recovery only through an admitted owner, never browser storage containing credentials or hidden authority.

### WP-26 — Operate with limited permissions or offline
**Story:** As a user, I want to understand what I may view/change and how to recover access.
**Acceptance:** Disable unavailable actions with a reason, distinguish denial from disconnected Node, and offer supported reconnect/refresh paths. Cached data is visibly stale and not mutation authority. Do not queue consequential offline mutations without an explicit future contract.

### WP-27 — Verify changes and undo where supported
**Story:** As a user, I want a concise result and a safe way back after changing organization.
**Acceptance:** A receipt-backed result names the exact affected entity and relationship. Navigate to authoritative details. Offer undo only when a real inverse operation is admitted; it uses fresh validation/confirmation and does not erase audit history. No decorative undo toast with no operation behind it.

## Delivery sequence

1. Qualify current read/navigation slice: WP-01, 07, 08, 14, 16, 18, 19, 24–26 within admitted operations.
2. Protocol → SDK → Node → CLI qualification for creation/membership: WP-02–06, 15, 17; then expose the corresponding client actions.
3. Qualify updates/context/lifecycle: WP-09–13, 23, 27 with explicit contracts.
4. Complete conversation/history and link navigation: WP-20–22 without blocking headless correctness.

## Verification matrix

Every delivered story is exercised against ready and unavailable contexts; relevant mutations additionally cover denied, stale revision, duplicate submit, expired confirmation, interrupted response, and reconciled receipt. Test Workspace A/Project A versus Workspace B/Project B for identity isolation and stale callbacks. Render wide and 320/390px compact views, long names, duplicate names, empty and bounded/paginated lists, both appearances, keyboard-only operation, focus restoration, and accessibility scans. Use explicitly labelled inert fixtures for renderer tests; qualify native transport and actual Node separately. No microphone activation or paid provider calls are needed for organizational CRUD/navigation qualification.
