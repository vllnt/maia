import {
  type ConnectionListResult,
  type ConnectionModelsListResult,
  MAX_CONNECTION_PAGE_SIZE,
  type ProtocolError,
  sessionAcceptsModel,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { MigrationFile } from "../format/index.js";

import {
  ask,
  pages,
  type PlanContext,
  type PlanItem,
  type Read,
  type Refusal,
} from "./item.js";

type Agent = NonNullable<MigrationFile["agents"]>[number];
type Connection = ConnectionListResult["items"][number];

/** A Connection's model catalogue as the Node read it, or the Node's refusal to read it. */
type Catalogue =
  | { readonly error: ProtocolError; readonly ok: false }
  | { readonly models: ConnectionModelsListResult; readonly ok: true };

/** Model ids a refusal's fix names; the catalogue command lists them all. */
const LISTED_MODELS = 8;

const refuse = (code: string, reason: string, fix: string): Refusal => ({
  action: "refuse",
  code,
  fix,
  reason,
});

/** The Connection that serves an agent's model: the system-default vendor account of its executor. */
const servingOf = (
  connections: readonly Connection[],
  executor: string | undefined,
): Connection | undefined =>
  connections.find(
    (connection) =>
      connection.executor === executor &&
      connection.configRoot.kind === "system-default",
  );

/** What the plan needs of a vendor executor's system-default Connection: the executor, as the Node names it. */
const needsOf = (executor: string): Pick<Refusal, "needs"> => {
  const vendor = VENDOR_EXECUTOR_IDS.find((id) => id === executor);
  return vendor === undefined
    ? {}
    : { needs: { connection: { executor: vendor } } };
};

/** Why the catalogue's entry of the model refuses the agent's effort, if it does. */
const effortRefusal = (
  { effort, model }: Agent,
  entry: ConnectionModelsListResult["models"][number],
): Refusal | undefined => {
  if (effort === undefined || entry.efforts === undefined) return undefined;
  if (entry.efforts.includes(effort)) return undefined;
  return refuse(
    "effort_unavailable",
    `Model ${String(model)} takes no effort ${effort}.`,
    entry.efforts.length === 0
      ? "Remove 'effort': the model takes no explicit effort."
      : `Set 'effort' to one the model takes (${entry.efforts.join(", ")}), or remove it.`,
  );
};

/** An agent's model against the catalogue of the Connection that serves it. */
const catalogueRefusal = (
  agent: Agent,
  connectionId: string,
  catalogue: Catalogue | undefined,
): Refusal | undefined => {
  if (!catalogue?.ok)
    return refuse(
      catalogue?.error.code ?? "node_unavailable",
      `The Node did not list the models of Connection ${connectionId}: ${catalogue?.error.message ?? "no answer"}`,
      "Fix what the reason names, then plan again.",
    );
  const { models, truncated } = catalogue.models;
  const entry = models.find(({ id }) => id === agent.model);
  if (entry !== undefined) return effortRefusal(agent, entry);
  const listed = models.slice(0, LISTED_MODELS).map(({ id }) => id);
  return refuse(
    "model_unavailable",
    `Connection ${connectionId} offers no model of this id${truncated ? " among those the Node read" : ""}.`,
    `Set 'model' to one the Connection lists ('maia connection models list --connection ${connectionId}')${listed.length === 0 ? "" : `, such as ${listed.join(", ")}`}.`,
  );
};

/** Why the executor's system-default Connection cannot serve a model: the Node holds none, or a person disabled it. */
const connectionRefusal = (
  executor: string,
  connection: Connection | undefined,
): Refusal =>
  connection === undefined
    ? {
        ...refuse(
          "configuration_invalid",
          `The Node has no system-default ${executor} Connection to serve the model.`,
          `Create the system-default ${executor} Connection, then plan again.`,
        ),
        ...needsOf(executor),
      }
    : refuse(
        "connection_disabled",
        `The system-default ${executor} Connection ${connection.connectionId} is disabled.`,
        `Enable Connection ${connection.connectionId}, then plan again.`,
      );

/** The Connection an agent's model binds to, or why the Node would refuse the model. */
const routeOf = (
  agent: Agent,
  connections: readonly Connection[],
  catalogues: ReadonlyMap<string, Catalogue>,
): Refusal | { readonly connectionId: string } => {
  const executor = agent.executor ?? "";
  if (!sessionAcceptsModel(executor))
    return refuse(
      "invalid_argument",
      `The ${executor} executor takes no model; it uses its own default.`,
      "Remove 'model', or run the agent on an executor that takes one.",
    );
  const connection = servingOf(connections, executor);
  if (connection?.state !== "enabled")
    return connectionRefusal(executor, connection);
  const { connectionId } = connection;
  return (
    catalogueRefusal(agent, connectionId, catalogues.get(connectionId)) ?? {
      connectionId,
    }
  );
};

/** A catalogue read as a value: a refusal the Node gives is the agent's refusal, and a passing fault ends the plan. */
const catalogueOf = (
  context: PlanContext,
  connectionId: string,
): Read<readonly [string, Catalogue]> =>
  ask(context.dependencies.listConnectionModels?.({ connectionId })).pipe(
    Effect.map((models): Catalogue => ({ models, ok: true })),
    Effect.catchIf(
      ({ retryable }) => !retryable,
      (error) => Effect.succeed<Catalogue>({ error, ok: false }),
    ),
    Effect.map((catalogue) => [connectionId, catalogue] as const),
  );

/** The agents the plan creates with a model. */
const modelled = (
  agents: readonly Agent[],
  items: readonly PlanItem[],
): readonly Agent[] =>
  agents.filter(
    ({ model, sourceId }) =>
      model !== undefined &&
      items.some(
        (item) => item.sourceId === sourceId && item.action === "create",
      ),
  );

/** Every Connection the Node lists, page by page. */
const connectionsOf = (context: PlanContext): Read<readonly Connection[]> =>
  pages((afterCursor) =>
    ask(
      context.dependencies.listConnections?.({
        ...(afterCursor === undefined ? {} : { afterCursor }),
        limit: MAX_CONNECTION_PAGE_SIZE,
      }),
    ),
  );

/** The catalogue of each Connection that serves an agent's model, read once per Connection. */
const cataloguesOf = (
  context: PlanContext,
  agents: readonly Agent[],
  connections: readonly Connection[],
): Read<ReadonlyMap<string, Catalogue>> =>
  Effect.map(
    Effect.forEach(
      new Set(
        agents.flatMap(
          ({ executor }) =>
            servingOf(connections, executor)?.connectionId ?? [],
        ),
      ),
      (id) => catalogueOf(context, id),
    ),
    (entries) => new Map(entries),
  );

/** A plan item with its route: the Connection it binds to, or the refusal in its place. */
const routed = (
  item: PlanItem,
  route: Refusal | { readonly connectionId: string },
): PlanItem => {
  if (!("action" in route)) return { ...item, ...route };
  const { commandId, contentHash, sourceId } = item;
  return {
    ...route,
    ...(commandId === undefined ? {} : { commandId }),
    contentHash,
    sourceId,
  };
};

/**
 * Binds each agent the plan creates with a model to the Connection that
 * serves it: the system-default vendor account of its executor, whose model
 * catalogue lists the model and, when the catalogue says, the agent's
 * effort. An agent whose model no Connection serves is `refuse`, with the
 * code an apply would get and one way to fix it. The plan reads the
 * Connections and each needed catalogue once, and nothing when no agent to
 * create names a model.
 */
export const routeAgents = (
  context: PlanContext,
  file: MigrationFile,
  items: readonly PlanItem[],
): Read<readonly PlanItem[]> => {
  const agents = modelled(file.agents ?? [], items);
  if (agents.length === 0) return Effect.succeed(items);
  return Effect.gen(function* () {
    const connections = yield* connectionsOf(context);
    const catalogues = yield* cataloguesOf(context, agents, connections);
    return items.map((item) => {
      const agent = agents.find(({ sourceId }) => sourceId === item.sourceId);
      return agent === undefined
        ? item
        : routed(item, routeOf(agent, connections, catalogues));
    });
  });
};
