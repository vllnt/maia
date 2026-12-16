import type { RouteKind } from "@maiaos/client-core/cockpit";
import {
  askEveryNode,
  type CoordinatorToolOperation,
  localNodeRequestPayloadSchema,
  mergeNodePages,
  type NodeAnswer,
  type ProtocolError,
  type SessionResumeParameters,
  type SessionShowResult,
  sessionShowResultSchema,
} from "@maiaos/sdk";
import {
  resumeSupervised,
  type SupervisedResume,
} from "@maiaos/sdk/node/effect";
import { Effect, Predicate, Result } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import {
  failureOf,
  type Fleet,
  type FleetNode,
  fleetNodes,
  holderIn,
  refused,
  routes,
} from "../fleet/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  invalidNodeInput,
} from "../local-node/index.js";

/**
 * One coordinator tool call on one Node, as the coordinator: that Node's
 * coordinator gate decides it. A call that names `session.resume` takes the
 * resume as the supervised path sends it, so a parent claim made anywhere
 * else does not typecheck here; the SDK's request boundary refuses the rest.
 */
export type ToolReach = <TOperation extends CoordinatorToolOperation>(
  operation: TOperation,
  input: TOperation extends "session.resume" ? SupervisedResume : unknown,
) => CliNodeEffect<unknown>;

/** A tool's answer; a merged list where a Node failed still carries every other Node's rows. */
export type ToolAnswer =
  | CliNodeResult<unknown>
  | {
      readonly error: ProtocolError;
      readonly ok: false;
      readonly result: unknown;
    };

type ToolKind = Exclude<RouteKind, "inbox" | "terminal">;

/**
 * How a tool reaches the Nodes: to the one Node that holds the exact IDs it
 * names; without them, every Node's list merges, or this machine's Node
 * answers alone.
 */
type ToolRoute = {
  readonly held?: {
    readonly ids: (input: object) => unknown;
    readonly kind: ToolKind;
  };
  readonly merged?: true;
};

const LOCAL: ToolRoute = {};

const held = (kind: ToolKind, field: string, merged?: true): ToolRoute => ({
  held: {
    ids: (input) =>
      Predicate.hasProperty(input, field) ? input[field] : undefined,
    kind,
  },
  ...(merged === undefined ? {} : { merged }),
});

/** A Maia Session's history routes; a vendor session's lives on this machine. */
const HISTORY: ToolRoute = {
  held: {
    ids: (input) =>
      Predicate.hasProperty(input, "target") &&
      Predicate.hasProperty(input.target, "sessionId") &&
      Predicate.hasProperty(input.target, "kind") &&
      input.target.kind === "session"
        ? input.target.sessionId
        : undefined,
    kind: "session",
  },
};

/**
 * Every coordinator tool's route (D-175). Node resources (connections, port
 * leases, vendor discovery, the Node's status and updater, containers) stay
 * on this machine's Node, and so does each family with an ID no route kind covers:
 * Agents and Run ledgers, whose show and task tools could not follow a
 * routed list or create. A create goes where the exact Workspace ID it
 * names lives, and stays here without one.
 */
export const TOOL_ROUTES: ReadonlyMap<CoordinatorToolOperation, ToolRoute> =
  new Map<CoordinatorToolOperation, ToolRoute>([
    ["agents.list", LOCAL],
    ["agents.show", LOCAL],
    ["approval.list", held("session", "sessionId", true)],
    ["approval.respond", held("approval", "approvalId")],
    ["approval.show", held("approval", "approvalId")],
    ["browser.act", held("session", "sessionId")],
    ["browser.close", held("session", "sessionId")],
    ["browser.navigate", held("session", "sessionId")],
    ["browser.open", held("session", "sessionId")],
    ["browser.preview.start", held("session", "sessionId")],
    ["browser.preview.stop", held("session", "sessionId")],
    ["browser.screenshot", held("session", "sessionId")],
    ["browser.snapshot", held("session", "sessionId")],
    ["connection.detect", LOCAL],
    ["connection.list", LOCAL],
    ["connection.models.list", LOCAL],
    ["connection.show", LOCAL],
    ["connection.usage.show", LOCAL],
    ["container.index.list", LOCAL],
    ["discovery.sessions.list", LOCAL],
    ["node.status", LOCAL],
    ["node.update.pause", LOCAL],
    ["node.update.resume", LOCAL],
    ["node.update.show", LOCAL],
    ["port.lease.acquire", LOCAL],
    ["port.lease.list", LOCAL],
    ["port.lease.release", LOCAL],
    ["port.lease.renew", LOCAL],
    ["project.guard.show", held("project", "projectId")],
    ["project.list", { merged: true }],
    ["project.show", held("project", "projectId")],
    ["receipt.get", held("command", "commandId")],
    ["reference.resolve", held("project", "projectId")],
    ["routine.list", held("project", "projectId", true)],
    ["routine.runs", held("routine", "routineId")],
    ["routine.show", held("routine", "routineId")],
    ["run.ledger.create", LOCAL],
    ["run.ledger.list", LOCAL],
    ["run.ledger.task.dispatch", LOCAL],
    ["run.ledger.task.list", LOCAL],
    ["run.ledger.task.settle", LOCAL],
    ["run.ledger.task.show", LOCAL],
    ["session.archive", held("session", "sessionId")],
    ["session.background.list", held("session", "sessionId")],
    ["session.checkpoint.list", held("session", "sessionId")],
    ["session.command.list", held("session", "sessionId")],
    ["session.command.send", held("session", "sessionId")],
    ["session.create", held("workspace", "workspaceId")],
    ["session.diff", held("session", "sessionId")],
    ["session.events.list", held("session", "sessionId")],
    ["session.git.status", held("session", "sessionId")],
    ["session.history.read", HISTORY],
    ["session.list", held("project", "projectId", true)],
    ["session.observe", held("session", "sessionIds", true)],
    ["session.rename", held("session", "sessionId")],
    ["session.resume", held("session", "sessionId")],
    ["session.search", held("project", "projectId", true)],
    ["session.settings.set", held("session", "sessionId")],
    ["session.show", held("session", "sessionId")],
    ["session.start", held("session", "sessionId")],
    ["session.stop", held("session", "sessionId")],
    ["turn.cancel", held("turn", "turnId")],
    ["turn.interrupt", held("turn", "turnId")],
    ["turn.queue.list", held("session", "sessionId")],
    ["turn.queue.promote", held("turn", "turnId")],
    ["turn.send", held("session", "sessionId")],
    ["turn.show", held("turn", "turnId")],
    ["turn.wait", held("turn", "turnIds")],
    ["workspace.branches.list", held("workspace", "workspaceId")],
    ["workspace.code-host.show", held("workspace", "workspaceId")],
    ["workspace.list", held("project", "projectId")],
    ["workspace.show", held("workspace", "workspaceId")],
  ]);

/** Each kind's coordinator show read, which asks a Node whether it holds an ID. */
const PROBES: Readonly<
  Record<ToolKind, (id: string) => [CoordinatorToolOperation, object]>
> = {
  approval: (approvalId) => ["approval.show", { approvalId }],
  command: (commandId) => ["receipt.get", { commandId }],
  project: (projectId) => ["project.show", { projectId }],
  routine: (routineId) => ["routine.show", { routineId }],
  session: (sessionId) => ["session.show", { sessionId }],
  turn: (turnId) => ["turn.show", { turnId }],
  workspace: (workspaceId) => ["workspace.show", { workspaceId }],
};

const CHOOSE_NODE = "serve that Node alone with 'maia --node <name> mcp'";

type ToolNode = FleetNode<ToolReach>;

/** The exact IDs a call names, deduplicated; none when it names none or any is not an exact ID. */
const heldIds = (
  { ids, kind }: NonNullable<ToolRoute["held"]>,
  input: unknown,
): readonly string[] => {
  const value = Predicate.isObject(input) ? ids(input) : undefined;
  const named = [value].flat();
  return named.length > 0 &&
    named.every(
      (id): id is string => Predicate.isString(id) && routes({ id, kind }),
    )
    ? [...new Set(named)]
    : [];
};

/** One Node holds every ID, or the call refuses: IDs on different Nodes never split a call. */
const oneHolder =
  (ids: readonly string[]) =>
  (holders: readonly ToolNode[]): CliNodeResult<ToolNode> => {
    const names = [...new Set(holders.map(({ node }) => node))];
    const [holder] = holders;
    return holder !== undefined && names.length === 1
      ? { ok: true, value: holder }
      : refused(
          "invalid_argument",
          `${ids.join(", ")} are on different Nodes (${names.join(", ")}): call once per Node.`,
        );
  };

/** The Node that holds one ID, or why no one Node does. */
const holderOf = (nodes: readonly ToolNode[], kind: ToolKind, id: string) =>
  Effect.flatMap(
    holderIn(
      nodes,
      { id, kind },
      {
        choose: CHOOSE_NODE,
        probe: (reach) => reach(...PROBES[kind](id)),
      },
    ),
    (found) =>
      Result.isSuccess(found)
        ? Effect.succeed(found.success)
        : Effect.fail(found.failure.error),
  );

const holderOfAll = (
  nodes: readonly ToolNode[],
  kind: ToolKind,
  ids: readonly string[],
): CliNodeEffect<ToolNode> =>
  Effect.forEach(ids, (id) => holderOf(nodes, kind, id)).pipe(
    Effect.match({
      onFailure: (error) => ({ error, ok: false as const }),
      onSuccess: oneHolder(ids),
    }),
  );

type Page = { readonly items: readonly object[]; readonly nextCursor?: string };

const pageOf = (
  node: string,
  result: CliNodeResult<unknown>,
): CliNodeResult<Page> => {
  if (!result.ok) return result;
  const { value } = result;
  return Predicate.hasProperty(value, "items") && Array.isArray(value.items)
    ? { ok: true, value: value as Page }
    : refused("internal_error", `Node ${node} answered a list without items.`);
};

/** Whether the call continues a page: one Node's cursor pages that Node alone. */
const continues = (input: unknown): boolean =>
  Predicate.hasProperty(input, "afterCursor") &&
  input.afterCursor !== undefined &&
  input.afterCursor !== "0";

/** What a Node's observation says of itself, under the protocol's names: when it observed, and its stall threshold. */
const observationOf = (result: CliNodeResult<unknown>): object => {
  if (!result.ok) return {};
  const { value } = result;
  return {
    ...(Predicate.hasProperty(value, "observedAt")
      ? { observedAt: value.observedAt }
      : {}),
    ...(Predicate.hasProperty(value, "stallAfterSeconds")
      ? { stallAfterSeconds: value.stallAfterSeconds }
      : {}),
  };
};

/** Every Node's rows, each with its Node's name; a failed Node shows by name and fails the call. Each Node's entry keeps what its observation says of itself. */
const mergedAnswer =
  (operation: CoordinatorToolOperation) =>
  (answers: readonly NodeAnswer<unknown>[]): ToolAnswer => {
    const lists = mergeNodePages(
      answers.map(({ node, result }) => ({
        node,
        result: pageOf(node, result),
      })),
    );
    const merged = {
      ...lists,
      method: operation,
      nodes: lists.nodes.map((entry, index) => {
        const answer = answers[index];
        return answer === undefined
          ? entry
          : { ...entry, ...observationOf(answer.result) };
      }),
    };
    const failed = failureOf(merged.nodes);
    return failed === undefined
      ? { ok: true, value: merged }
      : { error: failed, ok: false, result: merged };
  };

const mergedList = (
  nodes: readonly ToolNode[],
  operation: CoordinatorToolOperation,
  input: unknown,
): Effect.Effect<ToolAnswer, never, SecureRandom.SecureRandom> =>
  continues(input)
    ? Effect.succeed(
        refused(
          "invalid_argument",
          `A cursor pages one Node: ${CHOOSE_NODE} to page it.`,
        ),
      )
    : Effect.map(
        askEveryNode(nodes, (reach) => reach(operation, input)),
        mergedAnswer(operation),
      );

/** The call as one Node gets it. */
type Send = (node: ToolNode) => CliNodeEffect<unknown>;

const shownOn = (
  reach: ToolReach,
  sessionId: string,
): CliNodeEffect<SessionShowResult> =>
  Effect.map(reach("session.show", { sessionId }), (answer) => {
    if (!answer.ok) return answer;
    const shown = sessionShowResultSchema.safeParse(answer.value);
    return shown.success
      ? { ok: true, value: shown.data }
      : refused("internal_error", "A Node answered an unknown Session show.");
  });

/**
 * A coordinator's `session.resume` through the SDK's one resume path (D-236):
 * an ended child waits for reconciliation, read from every Node the server
 * addresses, before the Node that holds it gets the parent claim the call
 * named. A coordinator cannot count the parent's children, so the claim stays
 * the caller's and that Node bounds it.
 */
const resumeOn =
  (nodes: readonly ToolNode[], parameters: SessionResumeParameters): Send =>
  ({ reach }) =>
    resumeSupervised(
      {
        claim: () => Effect.succeed({ ok: true, value: parameters.parent }),
        parentShows: (sessionId) =>
          Effect.map(
            askEveryNode(nodes, (asked) => shownOn(asked, sessionId)),
            (answers) => ({
              ok: true as const,
              value: answers.map(({ result }) => result),
            }),
          ),
        resumeSession: (resumed) => reach("session.resume", resumed),
        showSession: (sessionId) => shownOn(reach, sessionId),
      },
      parameters,
    );

/** The call among more than one Node: to the holder of its IDs, else merged or here. */
const routeAmong =
  (local: ToolNode, nodes: readonly ToolNode[], { held, merged }: ToolRoute) =>
  (
    operation: CoordinatorToolOperation,
    input: unknown,
    send: Send,
  ): Effect.Effect<ToolAnswer, never, SecureRandom.SecureRandom> => {
    const ids = held === undefined ? [] : heldIds(held, input);
    if (held !== undefined && ids.length > 0)
      return Effect.flatMap(holderOfAll(nodes, held.kind, ids), (holder) =>
        holder.ok ? send(holder.value) : Effect.succeed(holder),
      );
    return merged === undefined
      ? send(local)
      : mergedList(nodes, operation, input);
  };

const ROUTED: ReadonlySet<string> = new Set(TOOL_ROUTES.keys());

/** Whether an operation is a coordinator tool, which has a route. */
export const isRoutedTool = (
  operation: string,
): operation is CoordinatorToolOperation => ROUTED.has(operation);

/**
 * One coordinator tool call across the Nodes `maia mcp` addresses (D-175).
 * With one Node it goes there unchanged. Otherwise a call that names exact
 * IDs goes to the one Node that holds them, a list without them merges
 * every Node's, and anything else stays on this machine's Node. Each Node
 * gets the call as the coordinator, so its own coordinator gate decides. A
 * call the protocol's own request schema refuses, as a Node would, reads no
 * registry and asks no Node. A `session.resume` goes through `resumeOn` on
 * whichever Node it reaches.
 */
export const routeToolCall = (
  fleet: Fleet<ToolReach>,
  operation: CoordinatorToolOperation,
  input: unknown,
): Effect.Effect<ToolAnswer, never, SecureRandom.SecureRandom> => {
  const route = TOOL_ROUTES.get(operation) ?? LOCAL;
  const { local } = fleet;
  if (route.held === undefined && route.merged === undefined)
    return local.reach(operation, input);
  const checked = localNodeRequestPayloadSchema.safeParse({
    method: operation,
    parameters: input,
  });
  if (!checked.success) return invalidNodeInput(checked.error);
  const { data } = checked;
  return Effect.flatMap(fleetNodes(fleet), (space) => {
    if (!space.ok) return Effect.succeed(space);
    const send: Send =
      data.method === "session.resume"
        ? resumeOn(space.value, data.parameters)
        : ({ reach }) => reach(operation, input);
    return space.value.length === 1
      ? send(local)
      : routeAmong(local, space.value, route)(operation, input, send);
  });
};
