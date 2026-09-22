# Workspace and Project-list presentation

The mounted Workspace directory and selected Workspace's Project list use the pinned json-render React Native renderer. Each has two authored components and `includeStandard={false}`. Session list/detail, execution focus, recorded questions and trusted confirmations remain with their existing owners.

- `directory.tsx` admits only `WorkspaceDirectory` / `WorkspaceReference`; `projects.tsx` admits only `ProjectList` / `ProjectReference`. Complete public protocol results are validated before their bounded graphs are copied into renderer data. Generated actions, expressions, arbitrary props, URLs and state are rejected.
- Rows use names only from admitted Node resources. Selection checks exact IDs, revisions and view generation. Project selection additionally retains the parent revision and the membership page cursor used to load that Project, never the next-page cursor. Existing Session reads revalidate membership before and after access.
- `use-collection.ts` synchronizes the two real list owners with React. `lifecycle.ts` fences disposed mounts and render faults. Retry creates a fresh view lifetime; changing parent cannot adopt a previous parent's projection.
- `@maiaos/client-core/presentation` owns SDK catalog negotiation, deadlines, cancellation, generation/revision/parent checks and disposal. The two list profiles share one scoped collection lifetime; they do not introduce a general workflow or action engine.
- Platform adapters supply the existing SDK/native transport. Unsupported platforms return unavailable, never fixture data. The superseded handwritten Project-list read/render branch is removed; the private membership read used to verify Session access remains.

Browsing and paging do not change execution focus, dispatch work or authorize mutations. Closing a drawer cannot revoke another view or erase route-owned answer recovery.

The current catalog is `maia.presentation.portfolio/v1`; the previous directory-only catalog is rejected rather than silently supported through a compatibility path. This remains an operator-local candidate, not full R9a, release, mobile transport or user/device authority qualification. Current native Project-list qualification is pending. Synthetic browser fixtures are test boundaries, never a product fallback.
