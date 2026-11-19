import {
  type Connection,
  type ConnectionExecutorsListResult,
  EXECUTOR_CAPABILITIES,
  MAX_EXECUTOR_CONNECTIONS,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { ExecutorRegistry } from "../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { ConnectionRequest } from "./contract.js";

type ExecutorEntry = ConnectionExecutorsListResult["executors"][number];

type ShowParameters = Extract<
  ConnectionRequest,
  { readonly method: "connection.executors.show" }
>["parameters"];

/** The registry a report reads, and the accounts it lists; the Node composes both. */
export type ExecutorsReportServices = {
  readonly executors?: Pick<ExecutorRegistry<unknown>, "registrations">;
  readonly listExecutorConnections: (
    executor: string,
  ) => Effect.Effect<readonly Connection[], NodeRuntimeError>;
};

/**
 * Sign-in as the usage snapshot shows it: a read that answered means
 * signed-in, a probe the vendor refused for lack of a login means signed-out,
 * and anything else, a record never read included, means unknown.
 */
const loginState = ({
  usage,
}: Connection): ExecutorEntry["connections"][number]["login"] => {
  if (usage === undefined) return "unknown";
  if (usage.unavailable === undefined) return "signed-in";
  return usage.unavailable.reason === "signed_out" ? "signed-out" : "unknown";
};

const requireRegistry = (services: ExecutorsReportServices) =>
  services.executors === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node has no executor registry.",
        ),
      )
    : Effect.succeed(services.executors);

/** One registered executor with its declared capabilities and the accounts it runs on; a vendor account lists no model, as the vendor picks it. */
const entryOf = Effect.fn("Connection.executorEntry")(function* (
  services: ExecutorsReportServices,
  registration: {
    readonly capabilities: Readonly<Record<string, boolean>>;
    readonly id: string;
  },
) {
  const accounts = yield* services.listExecutorConnections(registration.id);
  return {
    capabilities: EXECUTOR_CAPABILITIES.filter(
      (name) => registration.capabilities[name],
    ),
    connections: accounts
      .slice(0, MAX_EXECUTOR_CONNECTIONS)
      .map((connection) => ({
        connection,
        login: loginState(connection),
        models: [],
      })),
    executor: registration.id,
  } satisfies ExecutorEntry;
});

export const listExecutors = Effect.fn("Connection.listExecutors")(function* (
  services: ExecutorsReportServices,
) {
  const registry = yield* requireRegistry(services);
  const executors = yield* Effect.forEach(
    registry.registrations,
    (registration) => entryOf(services, registration),
  );
  return { executors, method: "connection.executors.list" } as const;
});

export const showExecutor = Effect.fn("Connection.showExecutor")(function* (
  services: ExecutorsReportServices,
  { executor }: ShowParameters,
) {
  const registry = yield* requireRegistry(services);
  const registration = registry.registrations.find(({ id }) => id === executor);
  if (registration === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        `The ${executor} executor is not registered on this node.`,
      ),
    );
  return {
    executor: yield* entryOf(services, registration),
    method: "connection.executors.show",
  } as const;
});
