import {
  type Connection,
  type ConnectionModelsListResult,
  connectionModelsListResultSchema,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import {
  type GatewayModelsService,
  readGatewayAccess,
} from "../gateway/index.js";
import { type ConnectionRequest, refuse } from "../records/index.js";
import type { ConnectionUsageService } from "../usage/index.js";

type ModelsRequest = Extract<
  ConnectionRequest,
  { readonly method: "connection.models.list" }
>;

/** What a model list uses of the Node's services; the application's `Services` satisfies it. */
type ModelsServices = {
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: {
    readonly readConnection: (
      connectionId: string,
    ) => Effect.Effect<Connection, NodeRuntimeError>;
    readonly readRefusedModels: (
      connectionId: string,
    ) => Effect.Effect<readonly string[], NodeRuntimeError>;
  };
  readonly gatewayModels?: GatewayModelsService;
  readonly secrets?: SecretStoreService;
};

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
const listVendorModels = (services: ModelsServices, connection: Connection) => {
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
  services: ModelsServices,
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
export const listModels = Effect.fn("Connection.listModels")(function* (
  services: ModelsServices,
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
