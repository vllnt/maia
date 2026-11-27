import type {
  ProtocolError,
  Session,
  SessionListResult,
  SessionStopResult,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import { LOCAL_NODE } from "../../command-line/input/index.js";
import type { CliNodeEffect, CliNodeResult } from "../../local-node/index.js";

/** What stopping the children of a Session asks of one Node. */
export type ChildrenDependencies = {
  readonly listSessions: (input: {
    readonly afterCursor?: string;
    readonly limit: number;
    readonly parentSessionId: string;
    readonly states: readonly string[];
  }) => CliNodeEffect<SessionListResult>;
  readonly stopSession?: (input: {
    readonly expectedRevision: string;
    readonly sessionId: string;
  }) => CliNodeEffect<SessionStopResult>;
};

/** One read on this machine's Node and every registered remote Node, each answer labeled with its Node; the caller injects it, which keeps the fleet out of the command-tree cycle. */
export type EveryNode<TDependencies = ChildrenDependencies> = <TValue>(
  read: (dependencies: TDependencies) => CliNodeEffect<TValue>,
) => CliNodeEffect<
  readonly {
    readonly node: string;
    readonly result: CliNodeResult<TValue>;
  }[]
>;

/** What the fan-out found for one child, or for a Node that gave no answer: the error comes with its Node, and no child counts as stopped without that answer. A child its Node left unanswered by the fleet ask deadline carries the instant its parent's Node marked it orphaned (D-SPAWN). */
export type ChildStop = {
  readonly error?: ProtocolError;
  readonly node: string;
  readonly orphanedAt?: string;
  readonly sessionId?: string;
  readonly state?: string;
};

/**
 * Every state but the ended ones, `failed` and `stopped`: a parent's cancel
 * asks each such child, a never-started one included, and its Node answers
 * whether it stopped (D-375).
 */
const LIVE_STATES: readonly Exclude<Session["state"], "failed" | "stopped">[] =
  [
    "idle",
    "starting",
    "running",
    "waiting-approval",
    "interrupted",
    "recovering",
    "stopping",
  ];

const PAGE = 100;

/** Every direct child of the Session that has not ended on one Node, across pages. */
const liveChildren = (
  dependencies: ChildrenDependencies,
  parentSessionId: string,
  afterCursor?: string,
): CliNodeEffect<readonly Session[]> =>
  Effect.gen(function* () {
    const page = yield* dependencies.listSessions({
      ...(afterCursor === undefined ? {} : { afterCursor }),
      limit: PAGE,
      parentSessionId,
      states: LIVE_STATES,
    });
    if (!page.ok) return page;
    const { items, nextCursor } = page.value;
    if (nextCursor === undefined) return { ok: true, value: items };
    const rest = yield* liveChildren(dependencies, parentSessionId, nextCursor);
    return rest.ok ? { ok: true, value: [...items, ...rest.value] } : rest;
  });

const stopChild = (
  dependencies: ChildrenDependencies,
  node: string,
  { id, revision }: Session,
): Effect.Effect<ChildStop, never, Crypto.Crypto> =>
  Effect.map(
    dependencies.stopSession?.({ expectedRevision: revision, sessionId: id }) ??
      Effect.succeed({
        error: {
          code: "command_not_implemented",
          message: "Session stop is unavailable.",
          retryable: false,
        },
        ok: false as const,
      }),
    (stopped): ChildStop =>
      stopped.ok
        ? { node, sessionId: id, state: stopped.value.session.state }
        : { error: stopped.error, node, sessionId: id },
  );

/**
 * Stops every child of a Session that has not ended, on every Node, the
 * parent's own included. A Node that gives no answer, or a child that will
 * not stop, comes back with its error; no child counts as stopped without the
 * answer of its Node.
 */
export const stopChildren = (
  everyNode: EveryNode,
  parentSessionId: string,
): Effect.Effect<readonly ChildStop[], never, Crypto.Crypto> =>
  Effect.gen(function* () {
    const asked = yield* everyNode((reach) =>
      Effect.map(liveChildren(reach, parentSessionId), (listed) =>
        listed.ok
          ? { ok: true as const, value: { children: listed.value, reach } }
          : listed,
      ),
    );
    if (!asked.ok) return [{ error: asked.error, node: LOCAL_NODE }];
    const stopped = yield* Effect.forEach(asked.value, ({ node, result }) =>
      result.ok
        ? Effect.forEach(result.value.children, (child) =>
            stopChild(result.value.reach, node, child),
          )
        : Effect.succeed<readonly ChildStop[]>([{ error: result.error, node }]),
    );
    return stopped.flat();
  });
