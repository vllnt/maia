import {
  type Connection,
  type ConnectionExecutorsListResult,
  EXECUTOR_CAPABILITIES,
  MAX_EXECUTOR_CONNECTIONS,
  MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { ExecutorRegistry } from "../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ConnectionRequest } from "../records/index.js";

type ExecutorEntry = ConnectionExecutorsListResult["executors"][number];

type ListParameters = Extract<
  ConnectionRequest,
  { readonly method: "connection.executors.list" }
>["parameters"];
type ShowParameters = Extract<
  ConnectionRequest,
  { readonly method: "connection.executors.show" }
>["parameters"];

/** D-141's bounds for asking: four at a time, and 12 seconds for the whole pass. */
const REFRESH_CONCURRENCY = 4;
const REFRESH_DEADLINE = "12 seconds";

/** The registry a report reads, and the accounts it lists; the Node composes both. */
export type ExecutorsReportServices = {
  readonly executors?: Pick<ExecutorRegistry<unknown>, "registrations">;
  readonly listExecutorConnections: (
    executor: string,
  ) => Effect.Effect<readonly Connection[], NodeRuntimeError>;
  /** Reads one vendor account now and stores the reading; absent where the Node launches no vendor, so a refresh keeps the stored readings. */
  readonly refreshUsage?: (
    connection: Connection,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

/**
 * Sign-in as the usage snapshot shows it: a read that answered means
 * signed-in, a probe the vendor refused for lack of a login means signed-out,
 * and anything else, a record never read included, means unknown.
 */
export const loginState = ({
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

type Registration = {
  readonly capabilities: Readonly<Record<string, boolean>>;
  readonly id: string;
  readonly unavailable?: () => Effect.Effect<string | undefined>;
};

/** Why the executor cannot run a Session now, capped to the protocol's bound; nothing while it can. */
const unavailableOf = (
  registration: Registration,
): Effect.Effect<{ readonly unavailable?: { readonly reason: string } }> =>
  registration.unavailable === undefined
    ? Effect.succeed({})
    : registration.unavailable().pipe(
        Effect.map((reason) =>
          reason === undefined || reason.length === 0
            ? {}
            : {
                unavailable: {
                  reason: reason.slice(
                    0,
                    MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH,
                  ),
                },
              },
        ),
      );

/** The oldest `MAX_EXECUTOR_CONNECTIONS` accounts an executor runs on. */
const accountsOf = (services: ExecutorsReportServices, { id }: Registration) =>
  Effect.map(services.listExecutorConnections(id), (accounts) =>
    accounts.slice(0, MAX_EXECUTOR_CONNECTIONS),
  );

/**
 * With `refresh`, reads each account's vendor, four at a time, and stores
 * what it answered. A read that has not finished by the ask deadline is
 * dropped, and its account keeps the reading it had, which a client shows as
 * stale or unknown, never as a fresh number.
 */
const refreshAccounts = (
  services: ExecutorsReportServices,
  registrations: readonly Registration[],
  refresh: boolean | undefined,
) => {
  const { refreshUsage } = services;
  if (refresh !== true || refreshUsage === undefined) return Effect.void;
  return Effect.forEach(registrations, (registration) =>
    accountsOf(services, registration),
  ).pipe(
    Effect.flatMap((accounts) =>
      Effect.forEach(accounts.flat(), refreshUsage, {
        concurrency: REFRESH_CONCURRENCY,
        discard: true,
      }),
    ),
    Effect.timeoutOrElse({
      duration: REFRESH_DEADLINE,
      orElse: () => Effect.void,
    }),
  );
};

/**
 * One registered executor with its declared capabilities, the accounts it
 * runs on and, when it cannot run a Session now, why; a vendor account lists
 * no model, as the vendor picks it.
 */
const entryOf = Effect.fn("Connection.executorEntry")(function* (
  services: ExecutorsReportServices,
  registration: Registration,
) {
  const accounts = yield* accountsOf(services, registration);
  return {
    ...(yield* unavailableOf(registration)),
    capabilities: EXECUTOR_CAPABILITIES.filter(
      (name) => registration.capabilities[name],
    ),
    connections: accounts.map((connection) => ({
      connection,
      login: loginState(connection),
      models: [],
    })),
    executor: registration.id,
  } satisfies ExecutorEntry;
});

export const listExecutors = Effect.fn("Connection.listExecutors")(function* (
  services: ExecutorsReportServices,
  { refresh }: ListParameters,
) {
  const { registrations } = yield* requireRegistry(services);
  yield* refreshAccounts(services, registrations, refresh);
  const executors = yield* Effect.forEach(registrations, (registration) =>
    entryOf(services, registration),
  );
  return { executors, method: "connection.executors.list" } as const;
});

export const showExecutor = Effect.fn("Connection.showExecutor")(function* (
  services: ExecutorsReportServices,
  { executor, refresh }: ShowParameters,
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
  yield* refreshAccounts(services, [registration], refresh);
  return {
    executor: yield* entryOf(services, registration),
    method: "connection.executors.show",
  } as const;
});
