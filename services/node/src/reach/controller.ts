import { Effect, Exit, Option, Ref, Scope, Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import type { NodeApiReachBind } from "../runtime/node-api/reach-bind/index.js";

/** The reach setting: where the private-network listener binds, or off when `bind` is absent. */
export type ReachChange = { readonly bind?: NodeApiReachBind };

/** Opens the listener for a bind in the scope it runs in; closing that scope closes the listener. */
export type OpenReach = (
  bind: NodeApiReachBind,
) => Effect.Effect<unknown, NodeRuntimeError, Scope.Scope>;

/** What applying a setting got: no listener when the setting is off, a listener, or the error code of a failed open. */
export type ReachOutcome =
  | { readonly code: string; readonly state: "failed" }
  | { readonly state: "listening" | "off" };

type Live = { readonly key: string; readonly scope: Scope.Closeable };

type Hold = {
  readonly live: Ref.Ref<Option.Option<Live>>;
  readonly open: OpenReach;
  readonly parent: Scope.Scope;
};

const NONE = Option.none<Live>();

/** Opens a listener in a child of the Node's scope. A failed open is an outcome, never an error. */
const openNew = Effect.fn("Reach.open")(function* (
  hold: Hold,
  bind: NodeApiReachBind,
): Effect.fn.Return<ReachOutcome> {
  const scope = yield* Scope.fork(hold.parent);
  return yield* hold.open(bind).pipe(
    Scope.provide(scope),
    Effect.andThen(
      Ref.set(hold.live, Option.some({ key: bindKey(bind), scope })),
    ),
    Effect.as<ReachOutcome>({ state: "listening" }),
    Effect.catch((error) =>
      Scope.close(scope, Exit.void).pipe(
        Effect.andThen(Ref.set(hold.live, NONE)),
        Effect.andThen(
          Effect.logWarning(
            "maia.node.reach_failed",
            new Map<string, unknown>([["code", error.code]]),
          ),
        ),
        Effect.as<ReachOutcome>({ code: error.code, state: "failed" }),
      ),
    ),
  );
});

const bindKey = (bind: NodeApiReachBind): string =>
  `${bind.address}:${String(bind.port)}`;

/** Makes the live listener match the setting. The old listener closes beside the response, because a request on it can trigger its own close. */
const apply = Effect.fn("Reach.apply")(function* (
  hold: Hold,
  { bind }: ReachChange,
): Effect.fn.Return<ReachOutcome> {
  const current = yield* Ref.get(hold.live);
  if (
    bind !== undefined &&
    Option.exists(current, ({ key }) => key === bindKey(bind))
  )
    return { state: "listening" };
  if (bind === undefined) yield* Ref.set(hold.live, NONE);
  const outcome: ReachOutcome =
    bind === undefined ? { state: "off" } : yield* openNew(hold, bind);
  if (Option.isSome(current))
    yield* Scope.close(current.value.scope, Exit.void).pipe(
      Effect.forkIn(hold.parent),
    );
  return outcome;
});

/** Owns the private-network listener of one Node (D-230); a listener lives until a setting replaces it or the Node's scope closes. */
export const makeReachController = Effect.fn("Reach.controller")(function* (
  open: OpenReach,
) {
  const hold: Hold = {
    live: yield* Ref.make(NONE),
    open,
    parent: yield* Effect.scope,
  };
  const gate = yield* Semaphore.make(1);
  const last = yield* Ref.make<ReachOutcome>({ state: "off" });
  return {
    /** One setting at a time, so the last applied setting is the live one. */
    apply: (setting: ReachChange) =>
      gate.withPermit(
        apply(hold, setting).pipe(
          Effect.tap((outcome) => Ref.set(last, outcome)),
        ),
      ),
    /** What the last applied setting got; off before any. */
    status: Ref.get(last),
  };
});

export type ReachController = Effect.Success<
  ReturnType<typeof makeReachController>
>;
