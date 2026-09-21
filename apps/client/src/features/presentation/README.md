# Workspace directory presentation

The mounted Workspace directory uses the pinned json-render React Native renderer with an authored `WorkspaceDirectory` / `WorkspaceReference` registry and `includeStandard={false}`. Project and Session navigation, execution focus, recorded questions and trusted confirmations remain with their existing owners.

- `spec.ts` admits the complete protocol result through the public client-core contract before copying its bounded graph into renderer-owned data. Generated actions, expressions, arbitrary props, URLs and state are rejected.
- `directory.tsx` renders only admitted resources. A row selects a local browsing target through its exact ID, revision and view generation; it does not change execution focus or authorize a mutation.
- `use-directory.ts` synchronizes React with the scoped Effect view. `lifecycle.ts` rejects fault callbacks from disposed mounts.
- `@maiaos/client-core/presentation` owns SDK catalog negotiation, deadlines, cancellation, stale-response fencing and disposal. Platform adapters supply the existing SDK/native transport; unsupported platforms return unavailable rather than fixture data.

An error revokes that view's controls. Retry creates a new view lifetime. Closing or replacing a drawer cannot revoke another view or erase route-owned answer recovery.

This is the operator-local, directory-only profile, not full R9a, release, mobile transport or user/device authority qualification. Synthetic browser fixtures are test boundaries, never a product fallback.
