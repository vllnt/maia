import {
  combinePages,
  holderAmong,
  type NodeHolding,
  type NodeRouteError,
  type PagedNode,
  type RouteKind,
} from "@maiaos/client-core/cockpit";
import { type ProtocolError, receiptGetParametersSchema } from "@maiaos/sdk";
import * as Config from "effect/Config";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { cell, LOCAL_NODE } from "../command-line/index.js";
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";
import { isExactId } from "../reference/index.js";

/** D-141's bounds for asking every host: four at a time, 12 seconds each. */
const ASK_DEADLINE = Duration.seconds(12);
const ASK_CONCURRENCY = 4;

/** One Node a request addresses: its name and how this client reaches it. */
export type FleetNode<TReach> = {
  readonly node: string;
  readonly reach: TReach;
};

/** One Node's answer, labeled with its Node. */
export type NodeAnswer<TValue> = {
  readonly node: string;
  readonly result: CliNodeResult<TValue>;
};

/**
 * Where a Node's next page starts, or why it gave none. A Node that did not
 * answer is `unknown`, never assumed healthy; one that answered with a
 * refusal is `reachable`.
 */
export type ListedNode = PagedNode<ProtocolError> & {
  readonly reachability: "reachable" | "unknown";
};

/**
 * Whether a reading taken at `observedAt` still reads live at `now` (epoch
 * milliseconds, the clock of this client): within the ask deadline. An older
 * reading, or a time no one can read, is stale.
 */
export const freshnessOf = (
  observedAt: string,
  now: number,
): "live" | "stale" =>
  now - Date.parse(observedAt) <= Duration.toMillis(ASK_DEADLINE)
    ? "live"
    : "stale";

/** The ID a request targets and its kind. */
export type HeldId = { readonly id: string; readonly kind: RouteKind };

/** Why no one Node takes a request, and what each Node answered. */
export type NoHolder = {
  readonly error: ProtocolError;
  readonly holdings: readonly NodeHolding[];
};

export const refused = (code: string, message: string, retryable = false) => ({
  error: { code, message, retryable },
  ok: false as const,
});

/** The Nodes a request can address (D-175). */
export type Fleet<TReach> = {
  /** Reaches a registered remote Node by name. */
  readonly bind?: (name: string) => TReach;
  /** Whether `--node` chose the Node, which then stands alone. */
  readonly chosen: boolean;
  /** The Nodes this client paired with (N3), read from its own files. */
  readonly listPairedNodes?: () => CliNodeEffect<
    readonly { readonly name: string }[]
  >;
  /** The registry read; the CLI reads it as the operator, as its own step. */
  readonly listRemoteNodes?: (
    input: Record<string, never>,
  ) => CliNodeEffect<{ readonly nodes: readonly { readonly name: string }[] }>;
  /** The Node the request addresses: this machine's, or the one `--node` names. */
  readonly local: FleetNode<TReach>;
};

/** A launched Session's credential reaches its own Node alone. */
const actsAsSession = Effect.map(
  Effect.orElseSucceed(
    Config.option(Config.String("MAIA_SESSION_CREDENTIAL")),
    Option.none,
  ),
  Option.isSome,
);

/** A local Node without the registry keeps no remote Node: `--node <name>` reaches none either. */
const NO_REGISTRY: ReadonlySet<string> = new Set([
  "command_not_implemented",
  "unsupported_method",
]);

/** Every registered remote Node, then every paired one, bound in this client, after this machine's own. */
const withRemotes = <TReach>(
  local: FleetNode<TReach>,
  { paired, registered }: Record<"paired" | "registered", readonly string[]>,
  bind: (name: string) => TReach,
): CliNodeResult<readonly FleetNode<TReach>[]> => {
  if (registered.includes(LOCAL_NODE))
    return refused(
      "invalid_argument",
      "A remote Node is registered as 'local', the name of this machine's Node: remove it with 'maia node remove local' and install it under another name.",
    );
  const both = paired.find((name) => registered.includes(name));
  if (both !== undefined)
    return refused(
      "invalid_argument",
      `Node ${both} is both registered over SSH and paired: remove one with 'maia node pair remove ${both}' or 'maia node remove ${both}'.`,
    );
  const names = [...registered, ...paired];
  return {
    ok: true,
    value: [local, ...names.map((node) => ({ node, reach: bind(node) }))],
  };
};

/** The names this client paired with; none where the binding keeps no store. */
const pairedNames = (
  listPairedNodes: Fleet<unknown>["listPairedNodes"],
): CliNodeEffect<readonly string[]> =>
  listPairedNodes === undefined
    ? Effect.succeed({ ok: true, value: [] })
    : Effect.map(listPairedNodes(), (listed) =>
        listed.ok
          ? { ok: true, value: listed.value.map(({ name }) => name) }
          : listed,
      );

/**
 * The Nodes a request addresses: the one `--node` names, else this machine's
 * Node, every remote Node it registered in registry order, then every Node
 * this client paired with by name. A record counts by its name, whether
 * `node install` or another command created it; each Node's connector says
 * whether it answers. A Session's credential stays on its own Node.
 */
export const fleetNodes = <TReach>({
  bind,
  chosen,
  listPairedNodes,
  listRemoteNodes,
  local,
}: Fleet<TReach>): CliNodeEffect<readonly FleetNode<TReach>[]> =>
  Effect.gen(function* () {
    if (
      chosen ||
      bind === undefined ||
      listRemoteNodes === undefined ||
      (yield* actsAsSession)
    )
      return { ok: true, value: [local] };
    const listed = yield* listRemoteNodes({});
    if (!listed.ok && !NO_REGISTRY.has(listed.error.code)) return listed;
    const paired = yield* pairedNames(listPairedNodes);
    if (!paired.ok) return paired;
    const registered = listed.ok
      ? listed.value.nodes.map(({ name }) => name)
      : [];
    return withRemotes(local, { paired: paired.value, registered }, bind);
  });

/** Asks each Node, four at a time and, with more than one, each within 12 s; one Node's failure never hides another's answer. */
export const askEach = <TReach, TValue>(
  nodes: readonly FleetNode<TReach>[],
  ask: (reach: TReach) => CliNodeEffect<TValue>,
) =>
  Effect.forEach(
    nodes,
    ({ node, reach }) =>
      ask(reach).pipe(
        nodes.length === 1
          ? (asked) => asked
          : Effect.timeoutOrElse({
              duration: ASK_DEADLINE,
              orElse: () =>
                Effect.succeed<CliNodeResult<TValue>>(
                  refused(
                    "node_unavailable",
                    `Node ${node} did not answer within ${Duration.format(ASK_DEADLINE)}.`,
                    true,
                  ),
                ),
            }),
        Effect.map((result): NodeAnswer<TValue> => ({ node, result })),
      ),
    { concurrency: ASK_CONCURRENCY },
  );

/** Whether an ID routes: an exact ID of its kind, or any command ID `receipt.get` accepts (the caller's own key, never a name or prefix). */
export const routes = ({ id, kind }: HeldId): boolean =>
  kind === "command"
    ? receiptGetParametersSchema.safeParse({ commandId: id }).success
    : isExactId(kind, id);

const holdingOf = ({ node, result }: NodeAnswer<unknown>): NodeHolding => {
  if (result.ok) return { node, state: "holds" };
  return {
    node,
    state:
      result.error.code === "resource_not_found" ? "absent" : "unavailable",
  };
};

/** The error for a route client-core refused: its code, each Node it names, and how to choose a Node. */
const refusalOf = (
  { id, nodes = [], reason }: NodeRouteError,
  answers: readonly NodeAnswer<unknown>[],
  choose: string,
): ProtocolError => {
  switch (reason) {
    case "ambiguous":
      return refused(
        "node_ambiguous",
        `${id} is on ${String(nodes.length)} Nodes: ${nodes.join(", ")}. ${choose.charAt(0).toUpperCase()}${choose.slice(1)} to choose one.`,
      ).error;
    case "unavailable": {
      const why = answers.flatMap(({ node, result }) =>
        nodes.includes(node) && !result.ok
          ? [`${node} (${cell(result.error.message)})`]
          : [],
      );
      return refused(
        "node_unavailable",
        `${id} could be on a Node that did not answer: ${why.join(", ")}. Retry, or ${choose}.`,
        true,
      ).error;
    }
    case "unknown":
      return refused("resource_not_found", `No Node holds ${id}.`).error;
  }
};

/** How to ask a Node whether it holds an ID, and how a refusal says to name one Node. */
export type HolderSearch<TReach> = {
  readonly choose: string;
  readonly probe: (reach: TReach) => CliNodeEffect<unknown>;
};

/**
 * The one Node that holds the ID, by client-core's rule over every Node's
 * answer to the kind's `probe`: two holders, or a Node that could hold the
 * ID and did not answer, refuse, and `choose` says how to name one Node.
 */
export const holderIn = <TReach>(
  nodes: readonly FleetNode<TReach>[],
  { id, kind }: HeldId,
  { choose, probe }: HolderSearch<TReach>,
): Effect.Effect<
  Result.Result<FleetNode<TReach>, NoHolder>,
  never,
  SecureRandom.SecureRandom
> =>
  Effect.map(askEach(nodes, probe), (answers) => {
    const holdings = answers.map(holdingOf);
    const holder = holderAmong(kind, id, holdings);
    const found = Result.isSuccess(holder)
      ? nodes.find(({ node }) => node === holder.success)
      : undefined;
    if (found !== undefined) return Result.succeed(found);
    const error = Result.isFailure(holder)
      ? refusalOf(holder.failure, answers, choose)
      : refused("resource_not_found", `No Node holds ${id}.`).error;
    return Result.fail({ error, holdings });
  });

/** Every Node's items, each labeled with its Node, and each Node's next page or failure (client-core's merge). */
export const mergeLists = <TItem extends object>(
  answers: readonly NodeAnswer<{
    readonly items: readonly TItem[];
    readonly nextCursor?: string;
  }>[],
) => {
  const { items, nodes } = combinePages(
    answers.map(({ node, result }) => ({
      node,
      page: result.ok
        ? Result.succeed(result.value)
        : Result.fail(result.error),
    })),
  );
  return {
    items,
    nodes: nodes.map((paged): ListedNode => ({
      ...paged,
      reachability:
        paged.error?.code === "node_unavailable" ? "unknown" : "reachable",
    })),
  };
};

/** A merged list's first failed Node's error, which fails the whole read. */
export const failureOf = (nodes: readonly ListedNode[]) =>
  nodes.find(({ error }) => error !== undefined)?.error;
