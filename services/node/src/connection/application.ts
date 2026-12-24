import { mkdir } from "node:fs/promises";

import {
  type Connection,
  type ConnectionModelsListResult,
  connectionModelsListResultSchema,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import { Clock, Effect, Option, Redacted } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  gatewayKeyRef,
  type SecretStoreService,
} from "../secret-store/index.js";

import type { ConnectionDatabaseOperations } from "./database-operations.js";
import {
  type ExecutorsReportServices,
  listExecutors,
  showExecutor,
} from "./executors/index.js";
import {
  type GatewayModelsService,
  readGatewayAccess,
} from "./gateway/index.js";
import {
  confirmChange,
  type HarnessChangeServices,
  type HarnessInstallerService,
  previewChange,
  startAutoUpdate,
} from "./install/index.js";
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
type GatewayCreateRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.gateway.create" }
>;
type ModelsRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.models.list" }
>;
type LoginRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.login.start" }
>;
type LoginCompleteRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.login.complete" }
>;
type UsageRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.usage.show" }
>;

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Connections require an authenticated operator without an Invocation attachment.",
  );

/** Vendor CLIs write the login inside this owner-private directory; Maia never reads it. */
export const ensureConnectionConfigRoot = Effect.fn(
  "Connection.ensureConfigRoot",
)(function* (result: ConnectionResult) {
  if (!("connection" in result)) return;
  const { configRoot } = result.connection;
  if (configRoot.kind !== "maia-managed") return;
  yield* Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "storage_failed",
        "The connection config root could not be prepared.",
      ),
    try: () => mkdir(configRoot.path, { mode: 0o700, recursive: true }),
  });
});

const refuse = (message: string) =>
  Effect.fail(makeNodeRuntimeError("configuration_invalid", message));

const requireRevision = (
  connection: Connection,
  expectedRevision: string,
): Effect.Effect<void, NodeRuntimeError> =>
  connection.revision === expectedRevision
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The connection changed since the expected revision.",
          true,
        ),
      );

/** Codex signs in through a browser or a device code; Claude Code with the code its page shows. */
const requireLoginFlow = (
  connection: Connection,
  flow: LoginRequest["parameters"]["flow"],
): Effect.Effect<void, NodeRuntimeError> => {
  if (connection.executor === EXECUTOR_IDS.claudeCode && flow !== "pasted-code")
    return refuse(
      "A Claude Code account signs in with the pasted-code flow: its sign-in page shows a code to paste back.",
    );
  if (connection.executor === EXECUTOR_IDS.codex && flow === "pasted-code")
    return refuse(
      "A Codex account signs in with the browser or device-code flow, not pasted-code.",
    );
  return Effect.void;
};

const requireSignableAccount = (
  connection: Connection,
): Effect.Effect<void, NodeRuntimeError> => {
  if (connection.executor === "gateway")
    return refuse(
      "A gateway connection signs in with its API key: run 'maia login gateway' for a new one.",
    );
  if (connection.state !== "enabled")
    return refuse("Enable the connection before signing in.");
  if (connection.configRoot.kind !== "maia-managed")
    return refuse(
      "A system-default account signs in with the vendor CLI itself; Maia signs in Maia-managed roots only.",
    );
  return Effect.void;
};

/** Checked before the vendor starts anything, so a refused request leaves no login running. */
const requireLoginTarget = (
  connection: Connection,
  request: LoginRequest,
): Effect.Effect<void, NodeRuntimeError> =>
  requireRevision(connection, request.parameters.expectedRevision).pipe(
    Effect.andThen(requireSignableAccount(connection)),
    Effect.andThen(requireLoginFlow(connection, request.parameters.flow)),
  );

const loginUsage = (services: Services, verb: "finish" | "start") =>
  services.connectionUsage === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          `This Node cannot ${verb} vendor sign-ins.`,
        ),
      )
    : Effect.succeed(services.connectionUsage);

/**
 * Holds the account's sign-in lock when this Node signs accounts in at all.
 * The account must exist first, so an unknown ID never gets a lock of its own.
 */
const withLoginLock = <TValue, TError, TContext>(
  services: Services,
  connectionId: string,
  effect: Effect.Effect<TValue, TError, TContext>,
) => {
  const usage = services.connectionUsage;
  return usage === undefined
    ? effect
    : services.database
        .readConnection(connectionId)
        .pipe(Effect.andThen(usage.withLoginLock(connectionId, effect)));
};

const startLocked = (
  services: Services,
  actorId: string,
  request: LoginRequest,
) =>
  Effect.gen(function* () {
    const replay = yield* services.database.replayConnectionLogin(
      actorId,
      request,
    );
    if (replay !== undefined) return replay;
    const connection = yield* services.database.readConnection(
      request.parameters.connectionId,
    );
    yield* requireLoginTarget(connection, request);
    const usage = yield* loginUsage(services, "start");
    const login = yield* usage.startLogin(connection, request.parameters.flow);
    // A start the journal refuses or a caller cuts short leaves no sign-in running.
    return yield* services.database
      .recordConnectionLogin(actorId, request, login)
      .pipe(Effect.onError(() => usage.endLogin(connection, login.loginId)));
  });

/** One sign-in step per account at a time, from the replay check to the journal write. */
const startLogin = Effect.fn("Connection.startLogin")(function* (
  services: Services,
  actorId: string,
  request: LoginRequest,
) {
  return yield* withLoginLock(
    services,
    request.parameters.connectionId,
    startLocked(services, actorId, request),
  );
});

/** The CLI already wrote the credential; the account's record moved on meanwhile. */
const signedInMeanwhile = (error: NodeRuntimeError) =>
  error.code === "storage_conflict"
    ? makeNodeRuntimeError(
        "storage_conflict",
        "Claude Code signed in, but the account changed while it waited: reload the account; it needs no new sign-in.",
      )
    : error;

/**
 * Hands the code to the sign-in `connection.login.start` left waiting and
 * records it once the CLI reports the account signed in. The code goes no
 * further than the CLI's standard input: not the journal, its digest, a
 * result or an error.
 */
const completeLocked = (
  services: Services,
  actorId: string,
  request: LoginCompleteRequest,
) =>
  Effect.gen(function* () {
    const replay = yield* services.database.replayConnectionLogin(
      actorId,
      request,
    );
    if (replay !== undefined) return replay;
    const { authorizationCode, connectionId, expectedRevision, loginId } =
      request.parameters;
    const connection = yield* services.database.readConnection(connectionId);
    yield* requireRevision(connection, expectedRevision);
    if (connection.executor !== EXECUTOR_IDS.claudeCode)
      return yield* refuse("Only a Claude Code sign-in finishes with a code.");
    const usage = yield* loginUsage(services, "finish");
    // From the hand-over to the journal write nothing cuts in: the CLI's
    // deadlines bound the wait, and a retry replays the kept result.
    return yield* Effect.uninterruptible(
      usage
        .completeLogin(connection, loginId, Redacted.make(authorizationCode))
        .pipe(
          Effect.andThen(
            services.database
              .recordConnectionLogin(actorId, request)
              .pipe(Effect.mapError(signedInMeanwhile)),
          ),
        ),
    );
  });

const completeLogin = Effect.fn("Connection.completeLogin")(function* (
  services: Services,
  actorId: string,
  request: LoginCompleteRequest,
) {
  return yield* withLoginLock(
    services,
    request.parameters.connectionId,
    completeLocked(services, actorId, request),
  );
});

/** Reads the vendor now and stores what it answered, or why it could not. */
const refreshStoredUsage = (
  services: Services,
  usage: ConnectionUsageService,
  connection: Connection,
) =>
  usage
    .refresh(connection)
    .pipe(
      Effect.flatMap((snapshot) =>
        services.database.recordConnectionUsage(
          connection.connectionId,
          snapshot,
        ),
      ),
    );

/** Reads the vendor first when asked; the stored record answers either way. */
const showUsage = Effect.fn("Connection.showUsage")(function* (
  services: Services,
  actorId: string,
  request: UsageRequest,
) {
  const connection = yield* services.database.readConnection(
    request.parameters.connectionId,
  );
  if (connection.executor === "gateway")
    return yield* refuse(
      "A gateway connection reports no account usage; the gateway keeps its own quotas.",
    );
  const usage = services.connectionUsage;
  if (request.parameters.refresh === true && usage !== undefined)
    yield* refreshStoredUsage(services, usage, connection);
  return yield* services.database.executeConnectionRequest(actorId, request);
});

/** The Node's secret store, checked against the key before any record exists. */
const requireStoreFor = (
  services: Services,
  apiKey: string,
): Effect.Effect<SecretStoreService, NodeRuntimeError> => {
  const { secrets } = services;
  if (secrets === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node has no secret store for gateway keys.",
      ),
    );
  return Buffer.byteLength(apiKey) > secrets.maximumBytes
    ? refuse(
        `The gateway API key is over the ${String(secrets.maximumBytes)}-byte limit of this Node's secret store.`,
      )
    : Effect.succeed(secrets);
};

/** Stores a key in the secret store; a key by reference has nothing to store. */
const keepGatewayKey = (
  secrets: SecretStoreService | undefined,
  connectionId: string,
  apiKey: string | undefined,
) =>
  secrets === undefined || apiKey === undefined
    ? Effect.succeed("referenced" as const)
    : secrets.put(gatewayKeyRef(connectionId), Redacted.make(apiKey));

/**
 * Journals the gateway record without its key, then stores the key in the
 * Node's secret store, or, for a key referenced by environment variable,
 * stores nothing: the Node reads the variable at each launch. A key over the
 * store's limit stops before the record exists. A retry with the same command
 * id replays the record and stores the key if the first attempt stopped before
 * it.
 */
const createGateway = Effect.fn("Connection.createGateway")(function* (
  services: Services,
  actorId: string,
  request: GatewayCreateRequest,
) {
  const { apiKey } = request.parameters;
  const secrets =
    apiKey === undefined ? undefined : yield* requireStoreFor(services, apiKey);
  const result = yield* services.database.executeConnectionRequest(
    actorId,
    request,
  );
  yield* ensureConnectionConfigRoot(result);
  if (
    result.method !== "connection.gateway.create" ||
    result.connection.configRoot.kind !== "maia-managed"
  )
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The gateway record has no Maia-managed root for its key.",
      ),
    );
  const keyCustody = yield* keepGatewayKey(
    secrets,
    result.connection.connectionId,
    apiKey,
  );
  return { ...result, keyCustody };
});

/**
 * The models Maia offers for a vendor CLI that cannot list its own: Claude
 * Code's documented aliases, each following the newest model of its family.
 * Codex lists its own (`model/list`). The list offers choices: a Session may
 * still name any model id of the right shape.
 */
const DECLARED_MODELS: Readonly<
  Record<string, readonly { displayName: string; id: string }[]>
> = {
  [EXECUTOR_IDS.claudeCode]: [
    { displayName: "Opus", id: "opus" },
    { displayName: "Sonnet", id: "sonnet" },
    { displayName: "Haiku", id: "haiku" },
  ],
};

/** Maia's short list for a vendor CLI that lists none (`DECLARED_MODELS`). */
const declaredModels = (connection: Connection) => {
  const declared = Object.hasOwn(DECLARED_MODELS, connection.executor)
    ? DECLARED_MODELS[connection.executor]
    : undefined;
  return declared === undefined
    ? undefined
    : connectionModelsListResultSchema.parse({
        connectionId: connection.connectionId,
        format: "declared",
        method: "connection.models.list",
        models: declared,
        omitted: 0,
        truncated: false,
      });
};

/** A vendor account's models: Maia's short list, or Codex's own through its CLI. */
const listVendorModels = (services: Services, connection: Connection) => {
  const declared = declaredModels(connection);
  if (declared !== undefined) return Effect.succeed(declared);
  if (connection.executor !== EXECUTOR_IDS.codex)
    return refuse("This account's executor lists no models.");
  return services.connectionUsage === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node cannot ask Codex for its models.",
        ),
      )
    : services.connectionUsage.listModels(connection);
};

/** What the account's source lists: its vendor CLI, Maia's short list or its gateway. */
const listSourceModels = Effect.fn("Connection.listSourceModels")(function* (
  services: Services,
  connection: Connection,
) {
  if (connection.executor !== "gateway")
    return yield* listVendorModels(services, connection);
  const models = services.gatewayModels;
  if (models === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node cannot reach gateways.",
      ),
    );
  const access = yield* readGatewayAccess(services.secrets, connection);
  if (Option.isNone(access)) return yield* refuse("Not a gateway connection.");
  return yield* models.list({
    ...access.value,
    connectionId: connection.connectionId,
  });
});

/** The source's list without the models this account's provider refused. */
const withoutRefused = (
  listed: ConnectionModelsListResult,
  refused: readonly string[],
): ConnectionModelsListResult => ({
  ...listed,
  models: listed.models.filter(({ id }) => !refused.includes(id)),
});

/**
 * The models an enabled account offers: a gateway's, read with its stored
 * key; Codex's, asked of its CLI; or Maia's short list for Claude Code.
 * A model a Session on the account last saw refused (`model_rejected`)
 * stays out: a source can list a model the account's provider does not
 * serve.
 */
const listModels = Effect.fn("Connection.listModels")(function* (
  services: Services,
  request: ModelsRequest,
) {
  const connection = yield* services.database.readConnection(
    request.parameters.connectionId,
  );
  if (connection.state !== "enabled")
    return yield* refuse("Enable the account before listing its models.");
  const listed = yield* listSourceModels(services, connection);
  return withoutRefused(
    listed,
    yield* services.database.readRefusedModels(connection.connectionId),
  );
});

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
