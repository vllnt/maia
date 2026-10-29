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
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import {
  cell,
  CliArgumentError,
  type CliCommandOutput,
  type CliDependencies,
  type CliTable,
  type CommandContext,
  type CommandEffect,
  exitCodeOf,
  formatRows,
  LOCAL_NODE,
  peekStdin,
  reportError,
  writeSuccess,
} from "../command-line/index.js";
import { type LeafRoute, ROUTE_ARGUMENT } from "../command-tree/index.js";
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";
import { argumentValue, isExactId } from "../reference/index.js";

/** D-141's bounds for asking every host: four at a time, 12 seconds each. */
const ASK_DEADLINE = Duration.seconds(12);
const ASK_CONCURRENCY = 4;

/** One Node a command addresses: its name and the command bound to it. */
type AddressedNode = {
  readonly context: CommandContext;
  readonly node: string;
};

/** One Node's answer, labeled with its Node. */
export type NodeAnswer<TValue> = {
  readonly node: string;
  readonly result: CliNodeResult<TValue>;
};

/** Where a Node's next page starts, or why it gave none. */
export type ListedNode = PagedNode<ProtocolError>;

const refused = (code: string, message: string, retryable = false) => ({
  error: { code, message, retryable },
  ok: false as const,
});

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

/** Every registered remote Node, bound in this invocation, after this machine's own. */
const withRemotes = (
  local: AddressedNode,
  names: readonly string[],
  bindNode: (name: string) => CliDependencies,
): CliNodeResult<readonly AddressedNode[]> =>
  names.includes(LOCAL_NODE)
    ? refused(
        "invalid_argument",
        "A remote Node is registered as 'local', the name of this machine's Node: remove it with 'maia node remove local' and install it under another name.",
      )
    : {
        ok: true,
        value: [
          local,
          ...names.map((node) => ({
            context: { ...local.context, dependencies: bindNode(node), node },
            node,
          })),
        ],
      };

/**
 * The Nodes a command addresses: the one `--node` names, else this machine's
 * Node and every remote Node it registered, in registry order. A record
 * counts by its name, whether `node install` or another command created it;
 * each Node's connector says whether it answers.
 */
const addressSpace = (
  context: CommandContext,
): CliNodeEffect<readonly AddressedNode[]> =>
  Effect.gen(function* () {
    const { bindNode, dependencies, node } = context;
    const local = { context, node: node ?? LOCAL_NODE };
    const list = dependencies.listRemoteNodes;
    if (
      node !== undefined ||
      bindNode === undefined ||
      list === undefined ||
      (yield* actsAsSession)
    )
      return { ok: true, value: [local] };
    const listed = yield* list({});
    if (listed.ok)
      return withRemotes(
        local,
        listed.value.nodes.map(({ name }) => name),
        bindNode,
      );
    return NO_REGISTRY.has(listed.error.code)
      ? { ok: true, value: [local] }
      : listed;
  });

/** Asks each Node, four at a time and, with more than one, each within 12 s; one Node's failure never hides another's answer. */
const askEach = <TValue>(
  nodes: readonly AddressedNode[],
  ask: (dependencies: CliDependencies) => CliNodeEffect<TValue>,
) =>
  Effect.forEach(
    nodes,
    ({ context, node }) =>
      ask(context.dependencies).pipe(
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

/**
 * One read on every Node the command addresses, each answer labeled with its
 * Node. A cursor pages one Node, so with more than one `paged` refuses.
 */
const readEach = <TValue>(
  context: CommandContext,
  read: (dependencies: CliDependencies) => CliNodeEffect<TValue>,
  paged: boolean,
): CliNodeEffect<readonly NodeAnswer<TValue>[]> =>
  Effect.flatMap(
    addressSpace(context),
    (space): CliNodeEffect<readonly NodeAnswer<TValue>[]> => {
      if (!space.ok) return Effect.succeed(space);
      if (paged && space.value.length > 1)
        return Effect.succeed(
          refused(
            "invalid_argument",
            "A cursor pages one Node: pass '--node <name>' with '--after'.",
          ),
        );
      return Effect.map(askEach(space.value, read), (value) => ({
        ok: true as const,
        value,
      }));
    },
  );

const holdingOf = ({ node, result }: NodeAnswer<unknown>): NodeHolding => {
  if (result.ok) return { node, state: "holds" };
  return {
    node,
    state:
      result.error.code === "resource_not_found" ? "absent" : "unavailable",
  };
};

/** The CLI's error for a route client-core refused: its code, and each Node it names. */
const refusalOf = (
  { id, nodes = [], reason }: NodeRouteError,
  answers: readonly NodeAnswer<unknown>[],
): ProtocolError => {
  switch (reason) {
    case "ambiguous":
      return refused(
        "node_ambiguous",
        `${id} is on ${String(nodes.length)} Nodes: ${nodes.join(", ")}. Pass --node <name> to choose one.`,
      ).error;
    case "unavailable": {
      const why = answers.flatMap(({ node, result }) =>
        nodes.includes(node) && !result.ok
          ? [`${node} (${cell(result.error.message)})`]
          : [],
      );
      return refused(
        "node_unavailable",
        `${id} could be on a Node that did not answer: ${why.join(", ")}. Retry, or pass --node <name>.`,
        true,
      ).error;
    }
    case "unknown":
      return refused("resource_not_found", `No Node holds ${id}.`).error;
  }
};

const LOCAL_NAMES =
  "Names and prefixes resolve on this machine's Node; pass --node <name> or use an exact ID.";

/**
 * A name or prefix resolves on the Node the command addresses. With remote
 * Nodes registered, a not-found says so; when the registry read fails, the
 * command runs without the hint.
 */
const onAddressedNode = (
  context: CommandContext,
  run: (bound: CommandContext) => CommandEffect,
): CommandEffect =>
  Effect.flatMap(addressSpace(context), (space) =>
    run(
      space.ok && space.value.length > 1
        ? { ...context, notFoundHint: LOCAL_NAMES }
        : context,
    ),
  );

/** The ID a command targets and its kind. */
type HeldId = { readonly id: string; readonly kind: RouteKind };

/** Each kind's public show read, which asks a Node whether it holds an ID. */
const PROBES: Readonly<
  Record<
    RouteKind,
    (dependencies: CliDependencies, id: string) => CliNodeEffect<unknown>
  >
> = {
  approval: (dependencies, approvalId) =>
    dependencies.showApproval?.({ approvalId }) ??
    Effect.die(new Error("Missing approval client.")),
  command: (dependencies, id) => dependencies.getReceipt(id),
  project: (dependencies, id) => dependencies.showProject(id),
  routine: (dependencies, routineId) =>
    dependencies.showRoutine?.({ routineId }) ??
    Effect.die(new Error("Missing routine client.")),
  session: (dependencies, id) => dependencies.showSession(id),
  terminal: (dependencies, id) => dependencies.showTerminal(id),
  turn: (dependencies, id) => dependencies.showTurn(id),
  workspace: (dependencies, id) => dependencies.showWorkspace(id),
};

/** Whether an ID routes: an exact ID of its kind, or any command ID `receipt.get` accepts (the caller's own key, never a name or prefix). */
const routes = ({ id, kind }: HeldId): boolean =>
  kind === "command"
    ? receiptGetParametersSchema.safeParse({ commandId: id }).success
    : isExactId(kind, id);

const isRouteKind = (word: string): word is RouteKind =>
  Object.hasOwn(PROBES, word);

/** The Node client-core's rule picks from every Node's answer, or the exit code of the refusal it wrote. */
const findHolder = (
  context: CommandContext,
  nodes: readonly AddressedNode[],
  { id, kind }: HeldId,
) =>
  Effect.map(
    askEach(nodes, (dependencies) => PROBES[kind](dependencies, id)),
    (answers) => {
      const holdings = answers.map(holdingOf);
      const holder = holderAmong(kind, id, holdings);
      const found = Result.isSuccess(holder)
        ? nodes.find(({ node }) => node === holder.success)
        : undefined;
      if (found !== undefined) return found;
      const refusal = Result.isFailure(holder)
        ? refusalOf(holder.failure, answers)
        : refused("resource_not_found", `No Node holds ${id}.`).error;
      return reportError(refusal, { ...context, nodes: holdings });
    },
  );

/**
 * Runs `run` on the one Node that holds the ID, read or mutation alike. An
 * exact ID or a command ID routes; a name or prefix runs on the Node the command addresses,
 * where it resolves as before. Without `--node` it asks every Node with the
 * kind's show read, and client-core's routing rule picks the holder: two
 * holders, or a Node that could hold the ID and did not answer, refuse.
 * `run` gets the holder as its Node, so a scoped list reads that Node alone.
 * The CLI keeps no answer for a later command.
 */
export const onHolder = (
  context: CommandContext,
  held: HeldId,
  run: (bound: CommandContext) => CommandEffect,
): CommandEffect =>
  Effect.gen(function* () {
    if (!routes(held)) return yield* onAddressedNode(context, run);
    const space = yield* addressSpace(context);
    if (!space.ok) return reportError(space.error, context);
    const [only, ...others] = space.value;
    if (only !== undefined && others.length === 0)
      return yield* run(only.context);
    const holder = yield* findHolder(context, space.value, held);
    if (typeof holder === "number") return holder;
    if (!context.json)
      context.io.stderr(`node: ${holder.node} (holds ${held.id})\n`);
    const resolution = {
      argument: "--node",
      id: holder.node,
      kind: "node",
      match: "id",
      reference: held.id,
    } as const;
    return yield* run({
      ...holder.context,
      node: holder.node,
      resolved: [...(holder.context.resolved ?? []), resolution],
    });
  });

/** Where a leaf's standard input names its ID, and the ID's kind. */
type InputRoute = {
  readonly idOf: (input: object) => unknown;
  readonly kind: RouteKind;
};

/**
 * Runs a leaf whose standard input names the ID it acts on, a create's input
 * or a piped preview, on the Node that holds that ID. The CLI reads the input
 * once, and the leaf reads it again there; an input without an exact ID
 * stays on the Node the command addresses.
 */
export const onInputHolder = (
  context: CommandContext,
  { idOf, kind }: InputRoute,
  run: (bound: CommandContext) => CommandEffect,
): CommandEffect =>
  context.node !== undefined || context.bindNode === undefined
    ? run(context)
    : Effect.flatMap(peekStdin(context), ({ context: replayed, input }) => {
        const id =
          typeof input === "object" && input !== null ? idOf(input) : undefined;
        return typeof id === "string"
          ? onHolder(replayed, { id, kind }, run)
          : run(replayed);
      });

/** The leaf a route dispatches: its usage, the tokens after its path, and its route argument or alternatives. */
export type RoutedLeaf = {
  readonly argument: LeafRoute;
  readonly tokens: readonly string[];
  readonly usage: string;
};

/**
 * The routing hook at leaf dispatch (D-175): when the leaf's route argument,
 * or the one of its alternatives the command gives, holds an exact ID, the
 * leaf runs on the one Node that holds it. A name, a prefix, a folder
 * default or no value (a piped preview names its own ID) leaves the leaf on
 * the Node the command addresses, where references resolve as before. A
 * malformed command is a usage error before the CLI asks any Node, and a
 * route of no known kind is a defect, never a guess.
 */
export const routeLeaf = (
  context: CommandContext,
  { argument, tokens, usage }: RoutedLeaf,
  run: (bound: CommandContext) => CommandEffect,
): CommandEffect => {
  const names = [argument].flat();
  const kinds = names.map((name) => ROUTE_ARGUMENT.exec(name)?.[1] ?? "");
  if (!kinds.every(isRouteKind))
    return Effect.die(new Error(`No route kind for ${names.join(" or ")}.`));
  return Effect.flatMap(
    Effect.forEach(names, (name) => argumentValue(usage, tokens, name)),
    (values) => {
      if (values.filter((value) => value !== undefined).length > 1)
        return Effect.fail(
          new CliArgumentError(`Give one of ${names.join(" or ")}.`),
        );
      const index = values.findIndex((value) => value !== undefined);
      const [id, kind] = [values[index], kinds[index]];
      return id === undefined || kind === undefined
        ? run(context)
        : onHolder(context, { id, kind }, run);
    },
  );
};

/** Every Node's items, each labeled with its Node, and each Node's next page or failure (client-core's merge). */
export const mergeLists = <TItem extends object>(
  answers: readonly NodeAnswer<{
    readonly items: readonly TItem[];
    readonly nextCursor?: string;
  }>[],
) =>
  combinePages(
    answers.map(({ node, result }) => ({
      node,
      page: result.ok
        ? Result.succeed(result.value)
        : Result.fail(result.error),
    })),
  );

/** After merged rows: each Node's next page, and each Node that failed, labeled with its Node. */
export const nodeLines = (nodes: readonly ListedNode[]): string =>
  nodes
    .map(({ error, nextCursor, node }) => {
      if (error !== undefined)
        return `error: ${node}: ${cell(error.message)}\n`;
      return nextCursor === undefined
        ? ""
        : `next: --node ${node} --after ${nextCursor}\n`;
    })
    .join("");

/** A merged list's text: a NODE column before each row, then each Node's next page or failure. */
export const formatMerged = <TItem extends { readonly node: string }>(
  {
    items,
    nodes,
  }: {
    readonly items: readonly TItem[];
    readonly nodes: readonly ListedNode[];
  },
  row: (item: TItem) => string,
  { empty, headers }: CliTable,
): string =>
  `${formatRows(items, (item) => `${item.node}\t${row(item)}`, {
    empty,
    headers: ["NODE", ...headers],
  })}${nodeLines(nodes)}`;

/**
 * Writes a merged read. When a Node failed, the result still lists every
 * other Node's rows and labels the failure with its Node; `ok` is false and
 * the exit code is that failure's.
 */
export const writeMerged = <
  TResult extends CliCommandOutput & {
    readonly result: { readonly nodes: readonly ListedNode[] };
  },
>(
  context: CommandContext,
  output: TResult,
  text: (output: TResult) => string,
): number => {
  const [failed] = output.result.nodes.flatMap(({ error }) =>
    error === undefined ? [] : [error],
  );
  writeSuccess(
    output,
    {
      ...context,
      ...(failed === undefined ? { ok: true } : { error: failed, ok: false }),
    },
    text,
  );
  return failed === undefined ? 0 : exitCodeOf(failed);
};

/** One list command: its read, whether a cursor pages it, and its two outputs. */
type ListSpec<TList> = {
  readonly merged: (answers: readonly NodeAnswer<TList>[]) => number;
  readonly paged: boolean;
  readonly read: (dependencies: CliDependencies) => CliNodeEffect<TList>;
  readonly sole: (result: CliNodeResult<TList>) => number;
};

/**
 * A list on every Node the command addresses. With one Node it prints that
 * Node's own result, as before; with more, the answers merge, and each row
 * and page names its Node.
 */
export const listEach = <TList>(
  context: CommandContext,
  { merged, paged, read, sole }: ListSpec<TList>,
): CommandEffect =>
  Effect.map(readEach(context, read, paged), (answers) => {
    if (!answers.ok) return reportError(answers.error, context);
    const [only, ...others] = answers.value;
    return only !== undefined && others.length === 0
      ? sole(only.result)
      : merged(answers.value);
  });
