# Workspace, Project and Session-list presentation

The mounted Workspace directory, Project list and selected Project's Session list use the pinned json-render React Native renderer. Each has two authored components and `includeStandard={false}`. Session detail, execution focus, recorded questions and trusted confirmations remain with their existing owners.

- `directory.tsx` admits only `WorkspaceDirectory` / `WorkspaceReference`; `projects.tsx` admits only `ProjectList` / `ProjectReference`; `sessions.tsx` admits only `SessionList` / `SessionReference`. Complete public protocol results are validated before their bounded graphs are copied into renderer data. Generated actions, expressions, arbitrary props, URLs and state are rejected.
- Rows use names only from admitted Node resources. Selection checks exact IDs, revisions and view generation. Project selection additionally retains the parent revision and the membership page cursor used to load that Project, never the next-page cursor. Existing Session reads revalidate membership before and after access.
- `use-collection.ts` synchronizes the three real list owners with React. `lifecycle.ts` fences disposed mounts and render faults. Retry creates a fresh view lifetime; changing parent cannot adopt a previous parent's projection.
- `@maiaos/client-core/presentation` owns SDK catalog negotiation, deadlines, cancellation, generation/revision/parent checks and disposal. The three list profiles share one scoped collection lifetime; they do not introduce a general workflow or action engine.
- Platform adapters supply the existing SDK/native transport. Unsupported platforms return unavailable, never fixture data. The superseded handwritten Project-list and Session-list read/render branches are removed; the private membership read used to verify Session access remains.

An authoritative membership conflict removes Session rows and the ineffective retry;
the view directs the operator to Browse Workspaces for a fresh Project selection.
Membership checks cover the bounded 100-Project window from the used cursor, while
rendered Session pages remain capped at 20.

Browsing and paging do not change execution focus, dispatch work or authorize mutations. Closing a drawer cannot revoke another view or erase route-owned answer recovery.

The Session list stays current by itself. `watchSessionList` (client-core) rereads the page after every committed Session or turn change the Node streams, and every two seconds while a turn runs, because record-level activity commits no event. Bursts coalesce into one read, and a refresh keeps the current page on screen until the new generation lands. Platforms without the observation relay never invent changes; the manual refresh stays.

Each Session row shows its Node-reported state and, when it has a live runtime, the runtime kind, health, running-turn duration, idle time, record count, last record kind and memory. `session-runtime.ts` formats only what the page's `observations` carry; a Session the Node reports without a runtime reads "No live runtime", never an invented state.

The current catalog is `maia.presentation.portfolio/v3`; previous portfolio v2, v1 and directory-only catalogs are rejected rather than silently supported through a compatibility path. This remains an operator-local candidate, not full R9a, release, mobile transport or user/device authority qualification. Current catalog-v3/Session-list native qualification is pending. Synthetic browser fixtures are test boundaries, never a product fallback.
