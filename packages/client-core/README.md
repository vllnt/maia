# `@maiaos/client-core`

> Status: private source-implemented client-core candidate; its terminal and
> single-session voice contracts are not release-qualified.

This package owns platform-neutral client use cases and projections that sit
between product renderers and `@maiaos/sdk`. Its implemented surface includes
`@maiaos/client-core/node-status`, `terminal`, `terminal-unavailable`,
`single-session`, `workspace-scope`, and the candidate `interaction` service.
`single-session` owns Effect services and strict bounded validation for
Realtime setup, Node-provided orchestrator context/tool calls, and local voice
proposals. `workspace-scope` owns the one immutable active Workspace scope used
by voice and orchestration. Its token, Workspace, orchestrator, and Pi relay
services are fail-closed by default. The relay service asks Node to preview
exactly one running `pi-rpc` Session, retains the returned
short-lived proof and immutable authority snapshot for explicit confirmation,
then sends only that exact confirmed request through the SDK. Its bounded
in-memory recovery registry preserves one admitted identity across component
remounts and A-to-B-to-A scope changes without persisting transcript content.
Node reconciliation decides whether an admitted request is safe to retry,
complete, expired, or permanently outcome-unknown.

The `portfolio` subpath composes existing SDK container and Session reads into
bounded 20-item pages. It verifies exact container membership and revisions
before and after Project Session reads. Browsing owns no execution focus,
conversation target, coordinator Session, or mutation authority. Interruption
reaches SDK cancellation; errors expose bounded public reason codes.

The `interaction` subpath provides an injected Effect Layer for bounded SDK
list/show/respond calls. It verifies exact Project/Session scope before answer
dispatch, propagates interruption, and preserves unverified mutation outcomes as
unknown without retrying or replacing command IDs. The `interaction-view`
subpath owns scoped reads and a bounded eight-intent, in-memory recovery owner
above Desktop target remounts. Known first-attempt rejections release the intent;
a failed retry cannot erase an earlier unknown outcome. Reconciliation always
uses the original frozen answer and command ID, never an automatic retry.
The Desktop candidate mounts these services but remains unqualified pending
independent acceptance and a real human/native answer. It does not create
Sessions, wake workers, or authorize operations.

It does not own a transport, credentials, native APIs, node lifecycle,
durability, terminal authority, or Pi session authority. The SDK remains the
public protocol client and the node remains the only authoritative terminal
backend. Native Realtime setup admits only the pinned Gateway WSS endpoint,
`vcst_` tokens, a bounded near-term expiry, and an empty tool list. Separately,
the SDK-backed orchestrator service retrieves the Node-owned prompt, exact
protocol-generated `maia` tool, and ephemeral scope, then forwards raw tool
calls without interpreting them. Local proposals are non-empty and capped at
4 KiB; only an exact server preview can enable explicit confirmation, and
neither a proposal nor a preview is evidence of delivery.
Observer
attach, resync, controller renew, restart, delete, and reconcile are not
exported.

Workspace scope is loaded only from the SDK's no-identity
`showWorkspaceContext` request or replaced after a validated, receipt-bound
`selectWorkspace` result. Selection checks the cached active Workspace/context
fence before forwarding an independently revision-fenced target Workspace to
the Node. A failed, stale, or superseded callback cannot replace the prior
scope. The deterministic scope key is a bounded local derivation used only for
projection reset and recovery lookup. The versioned voice prompt, tool
projection, and ephemeral voice scope come from Maia Node through the SDK and
must match the active Workspace/context fence; scoped voice work accepts
neither a caller-provided prompt nor an independent Workspace ID.

The target surface adds the Effect-owned authenticated observation
subscription, bounded view store, reconnect/reset policy, voice transport use
cases, and explicit Node profile handling needed by the shared Expo client.
Pure reducers project Node snapshots and records into the Swarm Canvas scene,
coverage, focus, and timeline. They remain rebuildable client state and do not
create durable resources, infer health, or expose Tauri/Expo APIs. See the
[Desktop and mobile client architecture](../../docs/clients/architecture.md).

Every request receives a bounded unique message ID and a 5.5-second client
deadline. Query timeouts are retryable; mutating timeouts are projected as
`outcome_unknown` and must be permanently fenced by the caller. Effect
interruption is forwarded to the SDK `AbortSignal`; it never converts an
unknown post-dispatch mutation into cancellation success. Errors contain only
operation, reason, and bounded operator-facing detail; terminal content,
credentials, endpoints, and request envelopes are not logged here.

The package is composed by `@maiaos/client` through its exported Effect-returning
service facade:

```ts
import { makeNodeStatusClientService } from "@maiaos/client-core/node-status";
import { validateVoiceProposal } from "@maiaos/client-core/single-session";
import { makeTerminalClientService } from "@maiaos/client-core/terminal";
import { makeWorkspaceScopeService } from "@maiaos/client-core/workspace-scope";
```

`@maiaos/client-core/presentation` owns the operator-local Workspace directory
and Project-list/Session-list SDK reads. The three profiles share one scoped collection owner
for deadlines, cancellation, generation fencing, revocation and disposal. Each
retains its own strict result and selection validation. Project navigation binds
the parent/Project revisions and input membership cursor. The authored Session-list
read delegates membership verification to Node; Session detail retains its existing
before/after membership checks. Session selection checks the current Session
revision and generation before local navigation. No renderer, platform API,
focus mutation or generated action handler belongs in this package.

Run focused verification with Node 24.19.0:

```sh
pnpm --filter @maiaos/client-core lint
pnpm --filter @maiaos/client-core typecheck
pnpm --filter @maiaos/client-core test
pnpm --filter @maiaos/client-core build
```

See [Architecture](../../ARCHITECTURE.md),
[Desktop and mobile clients](../../docs/clients/architecture.md), and
[component documentation](../../AGENTS.md#component-map).
