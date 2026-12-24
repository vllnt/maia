import {
  type CommandReceipt,
  type Connection,
  type ConnectionSystemConfirmParameters,
  type ConnectionSystemConfirmResult,
  connectionSystemConfirmResultSchema,
} from "@maiaos/protocol";
import { Effect, type Result, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  approve,
  approvePi,
  changedSincePreview,
  commandIdsOf,
  type ConfirmedItem,
  derivedCommandId,
  type IntegrationItem,
  parsed,
  planSetup,
  type SetupItem,
  type SystemSetupServices,
  unexpectedAnswer,
} from "./setup/index.js";
import { staleSetupConfirmation } from "./store/index.js";

export {
  approve,
  detectSystemConnections,
  parsed,
  previewSystemConnections,
  type SystemIntegration,
  type SystemSetupServices,
} from "./setup/index.js";

type UseInput = {
  readonly actorId: string;
  readonly commandId: string;
  readonly item: SetupItem;
};

const createConnection = Effect.fn("Connection.createSystemConnection")(
  function* (
    services: SystemSetupServices,
    input: UseInput,
    planned: { readonly maxConcurrentSessions: number; readonly name: string },
  ) {
    const created = yield* services.database.executeConnectionRequest(
      input.actorId,
      {
        method: "connection.create",
        parameters: {
          commandId: derivedCommandId(
            input.commandId,
            input.item.executor,
            "connection",
          ),
          configRootKind: "system-default",
          ...(input.item.endpoint?.credential === "helper"
            ? { endpointHost: input.item.endpoint.host }
            : {}),
          executor: input.item.executor,
          maxConcurrentSessions: planned.maxConcurrentSessions,
          name: planned.name,
        },
      },
    );
    if (created.method !== "connection.create")
      return yield* Effect.fail(staleSetupConfirmation());
    return { connection: created.connection, receipt: created.receipt };
  },
);

type UsedConnection = {
  readonly connection: Connection;
  readonly receipt?: CommandReceipt;
};

const useConnection = (
  services: SystemSetupServices,
  input: UseInput,
): Effect.Effect<UsedConnection, NodeRuntimeError> => {
  const planned = input.item.connection;
  if (planned === undefined) return Effect.fail(staleSetupConfirmation());
  return planned.action === "existing"
    ? Effect.map(
        services.database.readConnection(planned.connectionId),
        (connection) => ({ connection }),
      )
    : createConnection(services, input, planned);
};

/**
 * One executor: the executable approval first, then its Connection, so a
 * failed approval leaves no account that cannot run.
 */
const setUpItem = (
  services: SystemSetupServices,
  actorId: string,
  commandId: string,
) =>
  Effect.fn("Connection.setUpSystemItem")(function* (item: SetupItem) {
    const approval =
      item.executable?.action === "approve"
        ? yield* approve(services, commandId, item.executor)
        : undefined;
    const used = yield* useConnection(services, { actorId, commandId, item });
    return {
      ...(approval === undefined ? {} : { approvalReceipt: approval }),
      connection: used.connection,
      ...(used.receipt === undefined
        ? {}
        : { connectionReceipt: used.receipt }),
      executor: item.executor,
    } satisfies ConfirmedItem;
  });

/** pi: its approval alone, applied or kept. */
const setUpIntegration = (
  services: SystemSetupServices,
  commandId: string,
  expectedSha256: string | undefined,
) =>
  Effect.fn("Connection.setUpSystemIntegration")(function* (
    item: IntegrationItem,
  ) {
    const approval =
      item.executable?.action === "approve"
        ? yield* approvePi(
            services,
            commandIdsOf(commandId, item.executor),
            expectedSha256,
          )
        : undefined;
    return {
      ...(approval === undefined ? {} : { approvalReceipt: approval }),
      executor: item.executor,
    };
  });

const decodeConfirmed = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/** Runs each step to its end, even when another fails. */
const settleEach = <TItem, TValue>(
  items: readonly TItem[],
  step: (item: TItem) => Effect.Effect<TValue, NodeRuntimeError>,
) => Effect.forEach(items, (item) => Effect.result(step(item)));

/** The values of settled steps, or the first failure among them. */
const firstFailure = <TValue>(
  settled: readonly Result.Result<TValue, NodeRuntimeError>[],
) => Effect.all(settled.map((result) => Effect.fromResult(result)));

/**
 * Runs every executor's steps, each independent of the other, under command
 * ids derived from the setup command. When one fails, what the other did
 * stays and the first failure answers; setup then previews it as existing.
 */
const runPlan = Effect.fn("Connection.runSystemSetup")(function* (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemConfirmParameters,
) {
  const { expected, plan } = yield* planSetup(services, actorId, parameters);
  if (plan.inputDigest !== parameters.inputDigest)
    return yield* Effect.fail(changedSincePreview());
  const settled = yield* settleEach(
    plan.items.filter((item) => item.reason === undefined),
    setUpItem(services, actorId, parameters.commandId),
  );
  const approved = yield* settleEach(
    plan.integrations?.filter((item) => item.reason === undefined) ?? [],
    setUpIntegration(services, parameters.commandId, expected),
  );
  const items = yield* firstFailure(settled);
  const integrations = yield* firstFailure(approved);
  return yield* parsed(connectionSystemConfirmResultSchema, {
    actorId,
    commandId: parameters.commandId,
    delivery: "new",
    inputDigest: parameters.inputDigest,
    ...(plan.integrations === undefined ? {} : { integrations }),
    items,
    method: "connection.system.confirm",
  });
});

const otherOptIn = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "This setup was confirmed with another includeIntegrations; retry with the same value.",
  );

/** A stored result replays to a retry that asks for the same integrations. */
const replayed = (resultJson: string, includeIntegrations: boolean) =>
  decodeConfirmed(resultJson).pipe(
    Effect.mapError(unexpectedAnswer),
    Effect.flatMap((stored) =>
      parsed(connectionSystemConfirmResultSchema, {
        ...stored,
        delivery: "duplicate",
      }),
    ),
    Effect.filterOrFail(
      (result) => (result.integrations !== undefined) === includeIntegrations,
      otherOptIn,
    ),
  );

/**
 * Confirms a preview: the proof must name this actor, command and digest,
 * no confirmation may have claimed it, it must not have expired, and a fresh
 * detection must yield the same digest. A confirmed proof replays its
 * result; Node refuses a proof another confirmation claimed, so a plan runs
 * once.
 */
export const confirmSystemConnections = Effect.fn(
  "Connection.confirmSystemSetup",
)(function* (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemConfirmParameters,
): Effect.fn.Return<ConnectionSystemConfirmResult, NodeRuntimeError> {
  const preview = yield* services.database.systemSetup.claimPreview({
    actorId,
    commandId: parameters.commandId,
    inputDigest: parameters.inputDigest,
    proof: parameters.proof,
  });
  if (preview.state === "confirmed")
    return yield* replayed(
      preview.resultJson,
      parameters.includeIntegrations === true,
    );
  const result = yield* runPlan(services, actorId, parameters);
  yield* services.database.systemSetup.recordResult(
    parameters.proof,
    JSON.stringify(result),
  );
  return result;
});
