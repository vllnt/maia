import { createHash } from "node:crypto";

import {
  type CommandReceipt,
  type Connection,
  type ConnectionDetectResult,
  type ConnectionExecutor,
  type ConnectionSystemConfirmParameters,
  type ConnectionSystemConfirmResult,
  connectionSystemConfirmResultSchema,
  type ConnectionSystemPreviewParameters,
  type ConnectionSystemPreviewResult,
  type DetectedExecutor,
  integrationApplyClaudeCodeResultSchema,
  integrationApplyCodexResultSchema,
  integrationPlanClaudeCodeResultSchema,
  integrationPlanCodexResultSchema,
  integrationStatusClaudeCodeResultSchema,
  integrationStatusCodexResultSchema,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ConnectionDatabaseOperations,
  SystemSetupState,
} from "../index.js";

import { staleSetupConfirmation } from "./store.js";
import type { VendorCliService } from "./vendor-cli.js";

type IntegrationRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `integration.${string}` }
>;

/** Runs one integration request as `maia integration` does. */
export type SystemIntegration = (
  request: IntegrationRequest,
  envelopeCommandId: string,
) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;

export type SystemSetupServices = {
  readonly database: ConnectionDatabaseOperations;
  readonly integration: SystemIntegration;
  readonly vendorCli: VendorCliService;
};

type SetupItem = ConnectionSystemPreviewResult["items"][number];
type SkipReason = NonNullable<SetupItem["reason"]>;
type ConfirmedItem = ConnectionSystemConfirmResult["items"][number];
type Detected = {
  readonly item: DetectedExecutor;
  readonly state: SystemSetupState;
};

const DEFAULT_SESSIONS = 2;

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** A sub-command id derived from the setup command, so a retry replays it. */
const derivedCommandId = (
  commandId: string,
  executor: ConnectionExecutor,
  step: "approve" | "connection" | "plan",
): string =>
  `setup_${sha256(`${commandId}\u0000${executor}\u0000${step}`).slice(0, 40)}`;

const nextActionIsNone = (status: {
  readonly items: readonly [{ readonly nextAction: string }];
}): boolean => status.items[0].nextAction === "none";

const statusOf = (
  services: SystemSetupServices,
  executor: ConnectionExecutor,
) =>
  executor === "codex-cli"
    ? Effect.map(
        services.integration(
          {
            method: "integration.status.codex",
            parameters: { integration: "codex" },
          },
          "connection-detect",
        ),
        integrationStatusCodexResultSchema.parse,
      )
    : Effect.map(
        services.integration(
          {
            method: "integration.status.claude-code",
            parameters: { integration: "claude-code" },
          },
          "connection-detect",
        ),
        integrationStatusClaudeCodeResultSchema.parse,
      );

/** Active authority for the executor's integration; anything else needs approval. */
const isApproved = (
  services: SystemSetupServices,
  executor: ConnectionExecutor,
): Effect.Effect<boolean> =>
  statusOf(services, executor).pipe(
    Effect.map(nextActionIsNone),
    Effect.orElseSucceed(() => false),
  );

const systemConnection = (state: SystemSetupState) =>
  state.existing === undefined
    ? {}
    : {
        connection: {
          connectionId: state.existing.connectionId,
          name: state.existing.name,
          state: state.existing.state,
        },
      };

const detectOne = (
  services: SystemSetupServices,
  executor: ConnectionExecutor,
) =>
  Effect.all({
    approved: isApproved(services, executor),
    probe: services.vendorCli.detect(executor),
    state: services.database.systemSetup.state(executor),
  }).pipe(
    Effect.map(({ approved, probe, state }): Detected => ({
      item: {
        ...probe,
        ...systemConnection(state),
        executableApproved: approved,
        executor,
      },
      state,
    })),
  );

const detectBoth = (services: SystemSetupServices) =>
  Effect.all(
    [detectOne(services, "claude-code"), detectOne(services, "codex-cli")],
    { concurrency: 2 },
  );

export const detectSystemConnections = (
  services: SystemSetupServices,
): Effect.Effect<ConnectionDetectResult, NodeRuntimeError> =>
  Effect.map(detectBoth(services), ([claude, codex]) => ({
    executors: [claude.item, codex.item],
    method: "connection.detect",
  }));

/**
 * A Claude endpoint lives in its settings, which Claude Sessions do not
 * load, and a Codex `env_key` names a variable Sessions do not inherit, so
 * neither would reach the endpoint yet.
 */
const endpointSkip = (item: DetectedExecutor): SkipReason | undefined => {
  if (item.executor === "claude-code") return "settings-endpoint";
  return item.endpoint?.credential === "env-key"
    ? "env-key-endpoint"
    : undefined;
};

/** Why setup leaves a CLI alone, if it does. */
const skipReason = ({ item, state }: Detected): SkipReason | undefined => {
  if (!item.binary.found) return "missing";
  if (!item.binary.onNodePath) return "not-on-node-path";
  if (item.auth === "custom-endpoint") return endpointSkip(item);
  if (item.auth === "none") return "signed-out";
  if (item.auth === "unknown") return "auth-unknown";
  return state.existing === undefined && state.freeName === undefined
    ? "name-taken"
    : undefined;
};

const plannedConnection = (
  state: SystemSetupState,
  maxConcurrentSessions: number,
): NonNullable<SetupItem["connection"]> =>
  state.existing === undefined
    ? {
        action: "create",
        maxConcurrentSessions,
        name: state.freeName ?? "",
      }
    : {
        action: "existing",
        connectionId: state.existing.connectionId,
        name: state.existing.name,
      };

const planItem = (
  detected: Detected,
  maxConcurrentSessions: number,
): SetupItem => {
  const { item, state } = detected;
  const shared = {
    auth: item.auth,
    ...(item.endpoint === undefined ? {} : { endpoint: item.endpoint }),
    executor: item.executor,
  };
  const reason = skipReason(detected);
  if (reason !== undefined || !item.binary.found)
    return { ...shared, reason: reason ?? "missing" };
  const { path, version } = item.binary;
  return {
    ...shared,
    connection: plannedConnection(state, maxConcurrentSessions),
    executable: {
      action: item.executableApproved ? "existing" : "approve",
      path,
      ...(version === undefined ? {} : { version }),
    },
  };
};

/**
 * What a confirmation must find again: each executor's skip reason or its
 * target name, binary, version and sign-in, plus the actor, command and slot
 * cap. Whether a step still waits is no part of it, so a retry after a
 * partial confirmation still matches.
 */
const inputDigestOf = (
  actorId: string,
  parameters: ConnectionSystemPreviewParameters,
  items: readonly SetupItem[],
): string =>
  `sha256:${sha256(
    JSON.stringify([
      "connection.system.confirm",
      actorId,
      parameters.commandId,
      parameters.maxConcurrentSessions ?? "",
      items.map((item) => [
        item.executor,
        item.reason ?? "",
        item.auth,
        item.endpoint?.host ?? "",
        item.connection?.name ?? "",
        item.executable?.path ?? "",
        item.executable?.version ?? "",
      ]),
    ]),
  )}`;

const planSetup = (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemPreviewParameters,
) =>
  Effect.map(detectBoth(services), ([claude, codex]) => {
    const sessions = parameters.maxConcurrentSessions ?? DEFAULT_SESSIONS;
    const items = [
      planItem(claude, sessions),
      planItem(codex, sessions),
    ] as const;
    return { inputDigest: inputDigestOf(actorId, parameters, items), items };
  });

export const previewSystemConnections = Effect.fn(
  "Connection.previewSystemSetup",
)(function* (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemPreviewParameters,
): Effect.fn.Return<ConnectionSystemPreviewResult, NodeRuntimeError> {
  const plan = yield* planSetup(services, actorId, parameters);
  const issued = yield* services.database.systemSetup.issuePreview({
    actorId,
    commandId: parameters.commandId,
    inputDigest: plan.inputDigest,
  });
  return {
    actorId,
    commandId: parameters.commandId,
    ...issued,
    ...plan,
    method: "connection.system.preview",
  };
});

const approveCodex = Effect.fn("Connection.approveSystemCodex")(function* (
  services: SystemSetupServices,
  commandIds: { readonly apply: string; readonly plan: string },
) {
  const planned = integrationPlanCodexResultSchema.parse(
    yield* services.integration(
      {
        method: "integration.plan.codex",
        parameters: { integration: "codex" },
      },
      commandIds.plan,
    ),
  );
  const parameters = {
    commandId: commandIds.apply,
    planId: planned.plan.planId,
  };
  return integrationApplyCodexResultSchema.parse(
    yield* services.integration(
      { method: "integration.apply.codex", parameters },
      commandIds.apply,
    ),
  ).receipt;
});

const approveClaudeCode = Effect.fn("Connection.approveSystemClaudeCode")(
  function* (
    services: SystemSetupServices,
    commandIds: { readonly apply: string; readonly plan: string },
  ) {
    const planned = integrationPlanClaudeCodeResultSchema.parse(
      yield* services.integration(
        {
          method: "integration.plan.claude-code",
          parameters: { integration: "claude-code" },
        },
        commandIds.plan,
      ),
    );
    const parameters = {
      commandId: commandIds.apply,
      planId: planned.plan.planId,
    };
    return integrationApplyClaudeCodeResultSchema.parse(
      yield* services.integration(
        { method: "integration.apply.claude-code", parameters },
        commandIds.apply,
      ),
    ).receipt;
  },
);

/** Plans and applies the executable approval, as `maia integration <vendor> apply` would. */
const approve = (
  services: SystemSetupServices,
  commandId: string,
  executor: ConnectionExecutor,
) => {
  const commandIds = {
    apply: derivedCommandId(commandId, executor, "approve"),
    plan: derivedCommandId(commandId, executor, "plan"),
  };
  return executor === "codex-cli"
    ? approveCodex(services, commandIds)
    : approveClaudeCode(services, commandIds);
};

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

const setUpItem = (
  services: SystemSetupServices,
  actorId: string,
  commandId: string,
) =>
  Effect.fn("Connection.setUpSystemItem")(function* (item: SetupItem) {
    const used = yield* useConnection(services, { actorId, commandId, item });
    const approval =
      item.executable?.action === "approve"
        ? yield* approve(services, commandId, item.executor)
        : undefined;
    return {
      ...(approval === undefined ? {} : { approvalReceipt: approval }),
      connection: used.connection,
      ...(used.receipt === undefined
        ? {}
        : { connectionReceipt: used.receipt }),
      executor: item.executor,
    } satisfies ConfirmedItem;
  });

const decodeConfirmed = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const changedSincePreview = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The installed CLIs or Maia's accounts changed since the preview; run setup again.",
    true,
  );

/** Runs each planned step under a command id derived from the setup command. */
const runPlan = Effect.fn("Connection.runSystemSetup")(function* (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemConfirmParameters,
) {
  const plan = yield* planSetup(services, actorId, parameters);
  if (plan.inputDigest !== parameters.inputDigest)
    return yield* Effect.fail(changedSincePreview());
  const items = yield* Effect.forEach(
    plan.items.filter((item) => item.reason === undefined),
    setUpItem(services, actorId, parameters.commandId),
  );
  return connectionSystemConfirmResultSchema.parse({
    actorId,
    commandId: parameters.commandId,
    delivery: "new",
    inputDigest: parameters.inputDigest,
    items,
    method: "connection.system.confirm",
  });
});

/**
 * Confirms a preview: the proof must name this actor, command and digest,
 * and a fresh detection must yield the same digest. A retry replays steps
 * that already happened instead of doing them twice, and a confirmed proof
 * replays its result.
 */
export const confirmSystemConnections = Effect.fn(
  "Connection.confirmSystemSetup",
)(function* (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemConfirmParameters,
): Effect.fn.Return<ConnectionSystemConfirmResult, NodeRuntimeError> {
  const preview = yield* services.database.systemSetup.readPreview({
    actorId,
    commandId: parameters.commandId,
    inputDigest: parameters.inputDigest,
    proof: parameters.proof,
  });
  if (preview.state === "confirmed")
    return connectionSystemConfirmResultSchema.parse({
      ...decodeConfirmed(preview.resultJson),
      delivery: "duplicate",
    });
  const result = yield* runPlan(services, actorId, parameters);
  yield* services.database.systemSetup.recordResult(
    parameters.proof,
    JSON.stringify(result),
  );
  return result;
});
