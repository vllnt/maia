import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import type { MaiaRegisteredFeatureOperation } from "@maiaos/protocol/feature-registry";
import type * as Effect from "effect/Effect";

import type { LocalNodeRequestOptions } from "../request/index.js";

type CallBoundOperation = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly sdk: { readonly operation: "call" } }
>;

/**
 * The operations whose feature descriptor binds the typed call
 * (`sdk.operation` is `"call"`): a new operation reaches clients with no
 * SDK method of its own.
 */
export type LocalNodeCallMethod = CallBoundOperation["method"];

type LocalNodeCallEntry = {
  readonly [
    TOperation in CallBoundOperation as TOperation["method"]
  ]: readonly [TOperation["method"], TOperation["policy"]["idempotency"]];
}[LocalNodeCallMethod];

/**
 * Each call-bound operation and its idempotency, in registry order. A static
 * table keeps the feature descriptors out of client bundles; TypeScript reads
 * its entry type from them and rejects an extra or different entry; its test
 * rejects a missing one.
 */
export const LOCAL_NODE_CALL_ENTRIES = [
  ["session.fork.preview", "none"],
  ["session.fork.confirm", "command-id"],
  ["session.switch.preview", "none"],
  ["session.switch.confirm", "command-id"],
  ["session.placement.show", "none"],
  ["session.defaults.show", "none"],
  ["session.search", "none"],
  ["session.setup.preview", "none"],
  ["session.setup.confirm", "command-id"],
  ["session.rename", "command-id"],
  ["session.tools.set.preview", "command-id"],
  ["session.tools.set.confirm", "command-id"],
  ["session.settings.set", "command-id"],
  ["session.pin", "command-id"],
  ["session.unarchive", "command-id"],
  ["session.read.mark", "command-id"],
  ["session.snooze.set", "command-id"],
  ["session.snooze.clear", "command-id"],
  ["session.git.status", "none"],
  ["session.git.ship.preview", "none"],
  ["session.git.ship.confirm", "command-id"],
  ["session.background.list", "none"],
  ["session.background.mark", "command-id"],
  ["session.background.cancel.preview", "none"],
  ["session.background.cancel.confirm", "command-id"],
  ["turn.steer.preview", "none"],
  ["turn.steer.confirm", "command-id"],
  ["session.spawn.preview", "none"],
  ["session.spawn.confirm", "command-id"],
  ["session.spawn.record", "command-id"],
  ["session.spawn-caps.show", "none"],
  ["session.spawn-caps.preview", "none"],
  ["session.spawn-caps.confirm", "command-id"],
  ["project.discover", "none"],
  ["workspace.branches.list", "none"],
  ["workspace.code-host.show", "none"],
  ["workspace.code-host.access.show", "none"],
  ["workspace.code-host.pull-requests.list", "none"],
  ["workspace.code-host.issues.list", "none"],
  ["connection.executors.list", "none"],
  ["connection.executors.show", "none"],
  ["session.detach.preview", "none"],
  ["session.detach.confirm", "command-id"],
  ["reference.resolve", "none"],
  ["migration.plan.check", "none"],
  ["events.read", "none"],
  ["pr.merge.preview", "none"],
  ["pr.merge.confirm", "command-id"],
  ["session.pause.preview", "none"],
  ["session.pause.confirm", "command-id"],
  ["session.command.list", "none"],
  ["session.command.send", "command-id"],
  ["session.command.preview", "none"],
  ["session.command.confirm", "command-id"],
  ["session.tools.show", "none"],
  ["browser.open", "command-id"],
  ["browser.navigate", "command-id"],
  ["browser.snapshot", "none"],
  ["browser.act", "command-id"],
  ["browser.screenshot", "command-id"],
  ["browser.close", "command-id"],
  ["source-control.status", "none"],
  ["source-control.repositories.list", "none"],
  ["editor.list", "none"],
  ["editor.open", "command-id"],
] as const satisfies readonly LocalNodeCallEntry[];

/** Every call-bound operation, in registry order. */
export const LOCAL_NODE_CALL_METHODS: readonly LocalNodeCallMethod[] =
  LOCAL_NODE_CALL_ENTRIES.map(([method]) => method);

export type LocalNodeCallParameters<TMethod extends LocalNodeCallMethod> =
  Extract<LocalNodeRequestPayload, { readonly method: TMethod }>["parameters"];

export type LocalNodeCallResult<TMethod extends LocalNodeCallMethod> = Extract<
  LocalNodeSuccessResult,
  { readonly method: TMethod }
>;

/** One typed call of a descriptor-bound operation. */
export type LocalNodeCallClient = {
  readonly call: <TMethod extends LocalNodeCallMethod>(
    method: TMethod,
    parameters: LocalNodeCallParameters<TMethod>,
    options: LocalNodeRequestOptions,
  ) => Promise<LocalNodeCallResult<TMethod>>;
};

/** The Effect form of the typed call; `TError` is the requester's failure. */
export type LocalNodeEffectCallClient<TError> = {
  readonly call: <TMethod extends LocalNodeCallMethod>(
    method: TMethod,
    parameters: LocalNodeCallParameters<TMethod>,
    options: LocalNodeRequestOptions,
  ) => Effect.Effect<LocalNodeCallResult<TMethod>, TError>;
};
