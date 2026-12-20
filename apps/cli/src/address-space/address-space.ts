import type { RouteKind } from "@maiaos/client-core/cockpit";
import { askEveryNode, type ListedNode, type NodeAnswer } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import {
  cell,
  CliArgumentError,
  type CliCommandOutput,
  type CliDependencies,
  type CliServices,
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
import { type LeafRoute, ROUTE_ARGUMENT } from "../command-tree/usage/index.js";
import {
  failureOf,
  type FleetNode,
  fleetNodes,
  type HeldId,
  holderIn,
  refused,
  routes,
} from "../fleet/index.js";
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";
import { argumentValue } from "../reference/index.js";

/** One Node a command addresses: its name and the command bound to it. */
type AddressedNode = FleetNode<CommandContext>;

/** The Nodes a command addresses (D-175), each with the command bound to it. */
const addressSpace = (
  context: CommandContext,
): CliNodeEffect<readonly AddressedNode[]> => {
  const { bindNode, dependencies, node } = context;
  return fleetNodes({
    bind:
      bindNode &&
      ((name) => ({ ...context, dependencies: bindNode(name), node: name })),
    chosen: node !== undefined,
    listPairedNodes: dependencies.listPairedNodes,
    listRemoteNodes: dependencies.listRemoteNodes,
    local: { node: node ?? LOCAL_NODE, reach: context },
  });
};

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
      return Effect.map(
        askEveryNode(space.value, (bound) => read(bound.dependencies)),
        (value) => ({ ok: true as const, value }),
      );
    },
  );

/**
 * One read on this machine's Node and every registered remote Node, whatever
 * `--node` chose: a Session's children live wherever it delegated them
 * (D-236). Each answer names its Node.
 */
export const everyNode =
  (context: CommandContext) =>
  <TValue>(
    read: (dependencies: CliDependencies) => CliNodeEffect<TValue>,
  ): CliNodeEffect<readonly NodeAnswer<TValue>[]> =>
    Effect.flatMap(
      everyFleetNode(context),
      (nodes): CliNodeEffect<readonly NodeAnswer<TValue>[]> =>
        nodes.ok
          ? Effect.map(askEveryNode(nodes.value, read), (value) => ({
              ok: true as const,
              value,
            }))
          : Effect.succeed(nodes),
    );

const everyFleetNode = ({ bindNode, dependencies }: CommandContext) => {
  const local = bindNode?.(LOCAL_NODE) ?? dependencies;
  return fleetNodes({
    bind: bindNode,
    chosen: false,
    listPairedNodes: local.listPairedNodes,
    listRemoteNodes: local.listRemoteNodes,
    local: { node: LOCAL_NODE, reach: local },
  });
};

/** The names of the Nodes `everyNode` reads: a Session's subtree may be on any of them (D-389). */
export const everyNodeName = (
  context: CommandContext,
): CliNodeEffect<readonly string[]> =>
  Effect.map(everyFleetNode(context), (nodes) =>
    nodes.ok ? { ok: true, value: nodes.value.map(({ node }) => node) } : nodes,
  );

/**
 * The command bound to the Node a name addresses: this machine's `local` or a
 * registered remote Node; undefined when no known Node has the name.
 */
export const contextOfNode = (
  context: CommandContext,
  name: string,
): Effect.Effect<CommandContext | undefined, never, CliServices> =>
  Effect.map(addressSpace(context), (space) =>
    space.ok ? space.value.find(({ node }) => node === name)?.reach : undefined,
  );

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
  inbox: (dependencies, itemId) =>
    dependencies.showInboxItem?.({ itemId }) ??
    Effect.die(new Error("Missing inbox client.")),
  project: (dependencies, id) => dependencies.showProject(id),
  routine: (dependencies, routineId) =>
    dependencies.showRoutine?.({ routineId }) ??
    Effect.die(new Error("Missing routine client.")),
  session: (dependencies, id) => dependencies.showSession(id),
  terminal: (dependencies, id) => dependencies.showTerminal(id),
  turn: (dependencies, id) => dependencies.showTurn(id),
  workspace: (dependencies, id) => dependencies.showWorkspace(id),
};

const isRouteKind = (word: string): word is RouteKind =>
  Object.hasOwn(PROBES, word);

/** How a person names one Node when no one Node holds an ID. */
const CHOOSE_NODE = "pass --node <name>";

/** The Node client-core's rule picks from every Node's answer, or the exit code of the refusal it wrote. */
const findHolder = (
  context: CommandContext,
  nodes: readonly AddressedNode[],
  held: HeldId,
) =>
  Effect.map(
    holderIn(nodes, held, {
      choose: CHOOSE_NODE,
      probe: (bound) => PROBES[held.kind](bound.dependencies, held.id),
    }),
    (holder) =>
      Result.isSuccess(holder)
        ? holder.success
        : reportError(holder.failure.error, {
            ...context,
            nodes: holder.failure.holdings,
          }),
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
      return yield* run(only.reach);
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
      ...holder.reach,
      node: holder.node,
      resolved: [...(holder.reach.resolved ?? []), resolution],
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

/** After merged rows: each Node's next page, and each Node that failed, labeled with its Node. */
export const nodeLines = (nodes: readonly ListedNode[]): string =>
  nodes
    .map(({ error, nextCursor, node, reachability }) => {
      if (error !== undefined)
        return `${reachability === "unknown" ? "unknown" : "error"}: ${node}: ${cell(error.message)}\n`;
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
  const failed = failureOf(output.result.nodes);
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
