import type { ProtocolError } from "@maiaos/protocol";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { FLEET_ASK_DEADLINE_MS } from "../fleet-events/index.js";
import {
  NO_REPLY_CODE,
  type SupervisionAnswer,
} from "../session-supervision/index.js";

/** D-141's bound on a read of every Node: four Nodes at a time. */
export const FLEET_ASK_CONCURRENCY = 4;

const deadline = Duration.millis(FLEET_ASK_DEADLINE_MS);

/** One Node's answer to a read of every Node, labeled with the caller's name for that Node. */
export type NodeAnswer<TValue> = {
  readonly node: string;
  readonly result: SupervisionAnswer<TValue>;
};

/**
 * Where a Node's next page starts, or why it gave none. A Node that gave no
 * reply (`node_unavailable`) is `unknown`, never assumed healthy; one that
 * answered with a refusal is `reachable`.
 */
export type ListedNode = {
  readonly error?: ProtocolError;
  readonly nextCursor?: string;
  readonly node: string;
  readonly reachability: "reachable" | "unknown";
};

/** The answer that stands for a Node silent past the fleet ask deadline. */
const noReply = <TValue>(node: string): SupervisionAnswer<TValue> => ({
  error: {
    code: NO_REPLY_CODE,
    message: `Node ${node} did not answer within ${Duration.format(deadline)}.`,
    retryable: true,
  },
  ok: false,
});

/**
 * Asks each Node, four at a time and, with more than one, each within the
 * fleet ask deadline (12 s, D-141): one Node's failure or silence never
 * hides another's answer. The caller names each Node and says how it
 * reaches it, so the SDK reaches no Node the caller did not give.
 *
 * @example
 * askEveryNode(nodes, (client) => searchOn(client, query))
 */
export const askEveryNode = <TReach, TValue, TRequirements>(
  nodes: readonly { readonly node: string; readonly reach: TReach }[],
  ask: (
    reach: TReach,
  ) => Effect.Effect<SupervisionAnswer<TValue>, never, TRequirements>,
): Effect.Effect<readonly NodeAnswer<TValue>[], never, TRequirements> =>
  Effect.forEach(
    nodes,
    ({ node, reach }) =>
      ask(reach).pipe(
        nodes.length === 1
          ? (asked) => asked
          : Effect.timeoutOrElse({
              duration: deadline,
              orElse: () => Effect.succeed(noReply<TValue>(node)),
            }),
        Effect.map((result): NodeAnswer<TValue> => ({ node, result })),
      ),
    { concurrency: FLEET_ASK_CONCURRENCY },
  );

const listedNodeOf = ({
  node,
  result,
}: NodeAnswer<{ readonly nextCursor?: string }>): ListedNode => {
  if (!result.ok)
    return {
      error: result.error,
      node,
      reachability:
        result.error.code === NO_REPLY_CODE ? "unknown" : "reachable",
    };
  const { nextCursor } = result.value;
  return nextCursor === undefined
    ? { node, reachability: "reachable" }
    : { nextCursor, node, reachability: "reachable" };
};

/**
 * One list over every Node's page: each item labeled with its Node, in that
 * Node's order, Node by Node, and each Node's next page or failure, so a
 * Node that failed shows as its own error, never as missing rows. An ID two
 * Nodes hold shows once per Node.
 */
export const mergeNodePages = <TItem extends object>(
  answers: readonly NodeAnswer<{
    readonly items: readonly TItem[];
    readonly nextCursor?: string;
  }>[],
): {
  readonly items: readonly (TItem & { readonly node: string })[];
  readonly nodes: readonly ListedNode[];
} => ({
  items: answers.flatMap(({ node, result }) =>
    result.ok ? result.value.items.map((item) => ({ ...item, node })) : [],
  ),
  nodes: answers.map(listedNodeOf),
});
