import type { Connection } from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { SecretStoreService } from "../secret-store/index.js";

import type { ConnectionDatabaseOperations } from "./database-operations.js";
import {
  type ExecutorsReportServices,
  listExecutors,
  showExecutor,
} from "./executors/index.js";
import {
  createGateway,
  ensureConnectionConfigRoot,
  type GatewayModelsService,
} from "./gateway/index.js";
import {
  confirmChange,
  type HarnessChangeServices,
  type HarnessInstallerService,
  previewChange,
  startAutoUpdate,
} from "./install/index.js";
import {
  completeLogin,
  refreshStoredUsage,
  showUsage,
  startLogin,
} from "./login/index.js";
import { listModels } from "./models/index.js";
import type { ConnectionRequest, ConnectionResult } from "./records/index.js";
import {
  approveExecutable,
  confirmSystemConnections,
  confirmUpkeep,
  detectSystemConnections,
  previewSystemConnections,
  previewUpkeep,
  refreshUpkeep,
  type SystemSetupServices,
} from "./system/index.js";
import type { ConnectionUsageService } from "./usage/index.js";

type Services = {
  /** Vendor probes and sign-in; absent where the Node launches no vendor. */
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: ConnectionDatabaseOperations;
  /** The registered executors the executors reads report; absent where the Node registers none. */
  readonly executors?: ExecutorsReportServices["executors"];
  /** Gateway model lists; absent where the Node reaches no gateway. */
  readonly gatewayModels?: GatewayModelsService;
  /** npm and the machine facts an install needs; absent where the Node installs no CLI. */
  readonly harnessInstaller?: HarnessInstallerService;
  readonly profile: string;
  /** Gateway key custody; absent where the Node has no secret store. */
  readonly secrets?: SecretStoreService;
  /** Detection and `maia setup`; absent where the Node launches no vendor. */
  readonly systemSetup?: Omit<SystemSetupServices, "database">;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Connections require an authenticated operator without an Invocation attachment.",
  );

type SystemRequest = Extract<
  ConnectionRequest,
  {
    readonly method:
      | "connection.detect"
      | "connection.system.confirm"
      | "connection.system.preview"
      | "connection.upkeep.confirm"
      | "connection.upkeep.preview"
      | "connection.upkeep.refresh";
  }
>;

const isSystemRequest = (
  request: ConnectionRequest,
): request is SystemRequest =>
  request.method === "connection.detect" ||
  request.method.startsWith("connection.system.") ||
  request.method.startsWith("connection.upkeep.");

const runSystemRequest = (
  setup: SystemSetupServices,
  actorId: string,
  request: SystemRequest,
): Effect.Effect<ConnectionResult, NodeRuntimeError> => {
  switch (request.method) {
    case "connection.detect":
      return detectSystemConnections(setup, request.parameters);

    case "connection.system.confirm":
      return confirmSystemConnections(setup, actorId, request.parameters);

    case "connection.system.preview":
      return previewSystemConnections(setup, actorId, request.parameters);

    case "connection.upkeep.confirm":
      return confirmUpkeep(setup, actorId, request.parameters);

    case "connection.upkeep.preview":
      return previewUpkeep(setup, actorId, request.parameters);

    case "connection.upkeep.refresh":
      return refreshUpkeep(setup);
  }
};

/** The installed vendor CLIs as they are: detect, preview and confirm their use, and keep them current. */
const executeSystemRequest = (
  services: Services,
  actorId: string,
  request: SystemRequest,
): Effect.Effect<ConnectionResult, NodeRuntimeError> => {
  if (services.systemSetup === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node cannot detect vendor CLIs.",
      ),
    );
  return runSystemRequest(
    { ...services.systemSetup, database: services.database },
    actorId,
    request,
  );
};

type HarnessChangeRequest = Extract<
  ConnectionRequest,
  { readonly method: `harness.${string}` }
>;

const isHarnessChangeRequest = (
  request: ConnectionRequest,
): request is HarnessChangeRequest => request.method.startsWith("harness.");

const harnessChangeServices = (
  services: Services,
): HarnessChangeServices | undefined => {
  const { database, harnessInstaller, systemSetup } = services;
  if (systemSetup === undefined || harnessInstaller === undefined)
    return undefined;
  const setup = { ...systemSetup, database };
  return {
    approve: (commandId, executor) =>
      approveExecutable(setup, commandId, executor),
    installer: harnessInstaller,
    now: Effect.map(Clock.currentTimeMillis, (millis) => new Date(millis)),
    previews: {
      claim: database.systemSetup.claimPreview,
      issue: database.systemSetup.issuePreview,
    },
    store: database.harnessChange,
    vendorCli: systemSetup.vendorCli,
  };
};

/**
 * Updates each CLI whose policy is `auto`, for the life of the caller's
 * scope; a Node that installs no CLI starts nothing.
 */
export const startHarnessAutoUpdate = (services: Services) => {
  const change = harnessChangeServices(services);
  if (change === undefined) return Effect.void;
  return startAutoUpdate({ ...change, upkeep: services.database.upkeep });
};

/** Installs or updates Claude Code or Codex: preview, then one confirmation. */
const executeHarnessChange = (
  services: Services,
  actorId: string,
  request: HarnessChangeRequest,
): Effect.Effect<ConnectionResult, NodeRuntimeError> => {
  const change = harnessChangeServices(services);
  return change === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node cannot install vendor CLIs.",
        ),
      )
    : runHarnessChange(change, actorId, request);
};

const runHarnessChange = (
  change: HarnessChangeServices,
  actorId: string,
  request: HarnessChangeRequest,
): Effect.Effect<ConnectionResult, NodeRuntimeError> => {
  switch (request.method) {
    case "harness.install.confirm":
      return confirmChange(change, actorId, {
        kind: "install",
        parameters: request.parameters,
      });
    case "harness.install.preview":
      return previewChange(change, actorId, {
        kind: "install",
        parameters: request.parameters,
      });
    case "harness.update.confirm":
      return confirmChange(change, actorId, {
        kind: "update",
        parameters: request.parameters,
      });
    case "harness.update.preview":
      return previewChange(change, actorId, {
        kind: "update",
        parameters: request.parameters,
      });
  }
};

const executorsReport = (services: Services): ExecutorsReportServices => {
  const { connectionUsage: usage, database, executors } = services;
  return {
    ...(executors === undefined ? {} : { executors }),
    listExecutorConnections: database.listExecutorConnections,
    ...(usage === undefined
      ? {}
      : {
          refreshUsage: (connection: Connection) =>
            refreshStoredUsage(services, usage, connection),
        }),
  };
};

const dispatch = (
  services: Services,
  actorId: string,
  request: ConnectionRequest,
): Effect.Effect<ConnectionResult, NodeRuntimeError> => {
  if (isSystemRequest(request))
    return executeSystemRequest(services, actorId, request);
  if (isHarnessChangeRequest(request))
    return executeHarnessChange(services, actorId, request);
  if (request.method === "connection.gateway.create")
    return createGateway(services, actorId, request);
  if (request.method === "connection.executors.list")
    return listExecutors(executorsReport(services), request.parameters);
  if (request.method === "connection.executors.show")
    return showExecutor(executorsReport(services), request.parameters);
  if (request.method === "connection.models.list")
    return listModels(services, request);
  if (request.method === "connection.login.start")
    return startLogin(services, actorId, request);
  if (request.method === "connection.login.complete")
    return completeLogin(services, actorId, request);
  if (request.method === "connection.usage.show")
    return showUsage(services, actorId, request);
  return services.database.executeConnectionRequest(actorId, request);
};

// Precondition: the Node transport authenticated the profile's operator.
// Attached Maia-launched principals never manage accounts.
export const executeConnectionRequest = Effect.fn("Connection.executeRequest")(
  function* (
    services: Services,
    request: ConnectionRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<ConnectionResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    const result = yield* dispatch(services, client.actorId, request);
    if (request.method === "connection.create")
      yield* ensureConnectionConfigRoot(result);
    return result;
  },
);
