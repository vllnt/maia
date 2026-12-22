import { createHash } from "node:crypto";

import {
  type CommandReceipt,
  type Connection,
  type ConnectionDetectParameters,
  type ConnectionDetectResult,
  type ConnectionExecutor,
  type ConnectionSystemConfirmParameters,
  type ConnectionSystemConfirmResult,
  connectionSystemConfirmResultSchema,
  type ConnectionSystemPreviewParameters,
  type ConnectionSystemPreviewResult,
  type DetectedExecutor,
  EXECUTOR_IDS,
  integrationApplyClaudeCodeResultSchema,
  integrationApplyCodexResultSchema,
  integrationApplyPiResultSchema,
  integrationPlanClaudeCodeResultSchema,
  integrationPlanCodexResultSchema,
  integrationPlanPiResultSchema,
  integrationStatusClaudeCodeResultSchema,
  integrationStatusCodexResultSchema,
  integrationStatusPiResultSchema,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, Option, type Result, Schema } from "effect";

import { defaultAdmissionCaps } from "../../configuration/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ConnectionDatabaseOperations,
  SystemSetupState,
} from "../index.js";

import type { Availability, UpdateAvailability } from "./availability.js";
import { staleSetupConfirmation } from "./store.js";
import { upkeepOf } from "./upkeep-facts.js";
import type { DetectOptions, VendorCliService } from "./vendor-cli/index.js";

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
  /** Newest public vendor versions; absent where the Node reaches no registry. */
  readonly availability?: UpdateAvailability;
  readonly database: ConnectionDatabaseOperations;
  readonly integration: SystemIntegration;
  readonly vendorCli: VendorCliService;
};

type SetupItem = ConnectionSystemPreviewResult["items"][number];
type SkipReason = NonNullable<SetupItem["reason"]>;
type ConfirmedItem = ConnectionSystemConfirmResult["items"][number];
type IntegrationItem = NonNullable<
  ConnectionSystemPreviewResult["integrations"]
>[number];
type DetectedIntegration = NonNullable<
  ConnectionDetectResult["integrations"]
>[number];
/** An executor setup approves: a vendor CLI, or pi, which signs in elsewhere. */
type ApprovedExecutor = ConnectionExecutor | DetectedIntegration["executor"];
/** Whether setup must approve the installed binary, or cannot on this Node. */
type Approval = "approve" | "approved" | "unavailable";
type Detected = {
  readonly approval: Approval;
  readonly item: DetectedExecutor;
  readonly state: SystemSetupState;
};
type DetectedPi = {
  readonly approval: Approval;
  readonly item: DetectedIntegration;
};

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** A sub-command id derived from the setup command, so a retry replays it. */
const derivedCommandId = (
  commandId: string,
  executor: ApprovedExecutor,
  step: "approve" | "connection" | "plan",
): string =>
  `setup_${sha256(`${commandId}\u0000${executor}\u0000${step}`).slice(0, 40)}`;

const unexpectedAnswer = () =>
  makeNodeRuntimeError(
    "internal_error",
    "An integration step answered with an unexpected result.",
  );

/** Parses an integration answer as a typed failure, never a defect. */
export const parsed = <TValue>(
  schema: { readonly parse: (value: unknown) => TValue },
  value: unknown,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({ catch: unexpectedAnswer, try: () => schema.parse(value) });

type StatusItem = {
  readonly authorization?: { readonly executableSha256: string };
  readonly authorizationAvailable: boolean;
  readonly nextAction: string;
};

/** The SHA-256 of the executable an active authorization approves, if one is active. */
const activeSha256 = (status: {
  readonly items: readonly [StatusItem];
}): string | undefined => {
  const [item] = status.items;
  return item.nextAction === "none"
    ? item.authorization?.executableSha256
    : undefined;
};

/** The integration status request of an executor, as `maia integration status <executor>` sends it. */
const statusRequest = (executor: ApprovedExecutor) => {
  if (executor === EXECUTOR_IDS.pi)
    return {
      method: "integration.status.pi",
      parameters: { integration: EXECUTOR_IDS.pi },
    } as const;
  return executor === EXECUTOR_IDS.codex
    ? ({
        method: "integration.status.codex",
        parameters: { integration: "codex" },
      } as const)
    : ({
        method: "integration.status.claude-code",
        parameters: { integration: EXECUTOR_IDS.claudeCode },
      } as const);
};

/** The active authorization's executable digest, read through the executor's status schema. */
const activeOf = (executor: ApprovedExecutor, value: unknown) => {
  if (executor === EXECUTOR_IDS.pi)
    return Effect.map(
      parsed(integrationStatusPiResultSchema, value),
      activeSha256,
    );
  return executor === EXECUTOR_IDS.codex
    ? Effect.map(
        parsed(integrationStatusCodexResultSchema, value),
        activeSha256,
      )
    : Effect.map(
        parsed(integrationStatusClaudeCodeResultSchema, value),
        activeSha256,
      );
};

const statusOf = (
  services: SystemSetupServices,
  executor: ApprovedExecutor,
): Effect.Effect<string | undefined, NodeRuntimeError> =>
  services
    .integration(statusRequest(executor), "connection-detect")
    .pipe(Effect.flatMap((value) => activeOf(executor, value)));

/**
 * Approved when the active authorization approves this exact binary: a
 * CLI that updated itself since needs approval again. A Node that cannot
 * approve vendor executables (its platform, or a failing status) reports
 * `unavailable`.
 */
const approvalOf = (
  services: SystemSetupServices,
  executor: ApprovedExecutor,
  binary: DetectedExecutor["binary"],
): Effect.Effect<Approval> =>
  statusOf(services, executor).pipe(
    Effect.flatMap((approved) =>
      approved === undefined || !binary.found
        ? Effect.succeed<Approval>("approve")
        : Effect.map(services.vendorCli.sha256(binary.path), (current) =>
            Option.contains(current, approved) ? "approved" : "approve",
          ),
    ),
    Effect.orElseSucceed((): Approval => "unavailable"),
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
  options: DetectOptions,
) =>
  Effect.all({
    probe: services.vendorCli.detect(executor, options),
    state: services.database.systemSetup.state(executor),
  }).pipe(
    Effect.flatMap(({ probe, state }) =>
      Effect.map(
        approvalOf(services, executor, probe.binary),
        (approval): Detected => ({
          approval,
          item: {
            ...probe,
            ...systemConnection(state),
            executableApproved: approval === "approved",
            executor,
          },
          state,
        }),
      ),
    ),
  );

const detectBoth = (services: SystemSetupServices, options: DetectOptions) =>
  Effect.all(
    [
      detectOne(services, EXECUTOR_IDS.claudeCode, options),
      detectOne(services, EXECUTOR_IDS.codex, options),
    ],
    { concurrency: 2 },
  );

/** pi and whether its approval holds; it signs in through a gateway Connection, so setup reads no sign-in. */
const detectPi = (services: SystemSetupServices) =>
  Effect.flatMap(services.vendorCli.locatePi(), (binary) =>
    Effect.map(
      approvalOf(services, EXECUTOR_IDS.pi, binary),
      (approval): DetectedPi => ({
        approval,
        item: {
          binary,
          executableApproved: approval === "approved",
          executor: EXECUTOR_IDS.pi,
        },
      }),
    ),
  );

/** The item plus its upkeep facts, once the CLI exists. */
const withUpkeep = (
  services: SystemSetupServices,
  available: Availability,
  { approval, item }: Detected,
): Effect.Effect<DetectedExecutor, NodeRuntimeError> =>
  Effect.map(services.database.upkeep.state(item.executor), (state) => {
    const upkeep = upkeepOf({
      approval,
      available,
      binary: item.binary,
      executor: item.executor,
      ...(state === undefined ? {} : { state }),
    });
    return upkeep === undefined ? item : { ...item, upkeep };
  });

/** The maia a Session runs, when the request asks for it. */
const sessionCliOf = (
  services: SystemSetupServices,
  parameters: ConnectionDetectParameters,
) =>
  parameters.sessionCli === true
    ? Effect.map(services.vendorCli.sessionCli(), (sessionCli) => ({
        sessionCli,
      }))
    : Effect.succeed({});

/** The maia a Session runs and the integration executors, each when the request asks for it. */
const askedOf = (
  services: SystemSetupServices,
  parameters: ConnectionDetectParameters,
) =>
  Effect.all(
    [
      sessionCliOf(services, parameters),
      parameters.includeIntegrations === true
        ? Effect.map(detectPi(services), (pi) => ({
            integrations: [pi.item] as const,
          }))
        : Effect.succeed({}),
    ],
    { concurrency: 2 },
  ).pipe(Effect.map(([cli, integrations]) => ({ ...cli, ...integrations })));

/** The upkeep facts ride along when the request asks, so an older client keeps decoding detection. */
export const detectSystemConnections = (
  services: SystemSetupServices,
  parameters: ConnectionDetectParameters = {},
): Effect.Effect<ConnectionDetectResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const [[claude, codex], asked] = yield* Effect.all(
      [detectBoth(services, {}), askedOf(services, parameters)],
      { concurrency: 2 },
    );
    if (parameters.upkeep !== true)
      return {
        executors: [claude.item, codex.item],
        method: "connection.detect",
        ...asked,
      };
    const available = yield* services.availability?.cached ??
      Effect.succeed<Availability>({});
    return {
      executors: [
        yield* withUpkeep(services, available, claude),
        yield* withUpkeep(services, available, codex),
      ],
      method: "connection.detect",
      ...asked,
    };
  });

/**
 * A Codex `env_key` names a variable Sessions do not inherit, so it would
 * not reach the endpoint. A credential helper the CLI's config names runs
 * inside the CLI, so setup adopts it as the CLI's own config (D-456).
 */
const endpointSkip = (item: DetectedExecutor): SkipReason | undefined =>
  item.endpoint?.credential === "env-key" ? "env-key-endpoint" : undefined;

/** Why setup leaves a CLI alone, if it does. */
const skipReason = ({
  approval,
  item,
  state,
}: Detected): SkipReason | undefined => {
  if (!item.binary.found) return "missing";
  if (!item.binary.onNodePath) return "not-on-node-path";
  const endpoint =
    item.auth === "custom-endpoint" ? endpointSkip(item) : undefined;
  if (endpoint !== undefined) return endpoint;
  if (item.auth === "none") return "signed-out";
  if (item.auth === "unknown") return "auth-unknown";
  if (approval === "unavailable") return "approval-unavailable";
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
        maxConcurrentSessions: state.existing.maxConcurrentSessions,
        name: state.existing.name,
      };

const planItem = (
  detected: Detected,
  maxConcurrentSessions: number,
): SetupItem => {
  const { approval, item, state } = detected;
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
      action: approval === "approved" ? "existing" : "approve",
      path,
      ...(version === undefined ? {} : { version }),
    },
  };
};

/** pi's approval step, or why setup leaves it: setup never signs pi in or gives it a Connection. */
const planIntegration = ({ approval, item }: DetectedPi): IntegrationItem => {
  if (!item.binary.found) return { executor: item.executor, reason: "missing" };
  if (!item.binary.onNodePath)
    return { executor: item.executor, reason: "not-on-node-path" };
  if (approval === "unavailable")
    return { executor: item.executor, reason: "approval-unavailable" };
  const { path, version } = item.binary;
  return {
    executable: {
      action: approval === "approved" ? "existing" : "approve",
      path,
      ...(version === undefined ? {} : { version }),
    },
    executor: item.executor,
  };
};

/**
 * What a confirmation must find again: the actor, command and slot cap, and
 * for each executor its skip reason or its exact steps (create which name or
 * use which Connection, approve or keep which binary and version) with its
 * sign-in. Any change, a step another command already did included, refuses
 * the confirmation; setup then previews again.
 */
const inputDigestOf = (
  actorId: string,
  parameters: ConnectionSystemPreviewParameters,
  planned: PlannedIntegrations & { readonly items: readonly SetupItem[] },
): string =>
  `sha256:${sha256(
    JSON.stringify([
      "connection.system.confirm",
      actorId,
      parameters.commandId,
      parameters.maxConcurrentSessions ?? "",
      planned.items,
      ...(planned.integrations === undefined
        ? []
        : [planned.integrations, planned.executableSha256 ?? ""]),
    ]),
  )}`;

/** pi's plan when the request asks, with the SHA-256 the digest binds, so the confirmation refuses a binary changed after the preview. */
type PlannedIntegrations = {
  readonly executableSha256?: string;
  readonly integrations?: readonly [IntegrationItem];
};

/** A planned approval with its binary's hash; a binary setup cannot hash, it cannot approve. */
const hashedPlan = (
  services: SystemSetupServices,
  item: IntegrationItem,
): Effect.Effect<PlannedIntegrations> =>
  item.executable === undefined
    ? Effect.succeed({ integrations: [item] })
    : Effect.map(
        services.vendorCli.sha256(item.executable.path),
        Option.match({
          onNone: (): PlannedIntegrations => ({
            integrations: [
              { executor: item.executor, reason: "approval-unavailable" },
            ],
          }),
          onSome: (executableSha256): PlannedIntegrations => ({
            executableSha256,
            integrations: [item],
          }),
        }),
      );

const planIntegrations = (
  services: SystemSetupServices,
  parameters: ConnectionSystemPreviewParameters,
): Effect.Effect<PlannedIntegrations> =>
  parameters.includeIntegrations === true
    ? Effect.flatMap(detectPi(services), (pi) =>
        hashedPlan(services, planIntegration(pi)),
      )
    : Effect.succeed({});

/** The Sessions a planned account takes: the request's cap, else the Node's default. */
const sessionsOf = (
  services: SystemSetupServices,
  parameters: ConnectionSystemPreviewParameters,
) =>
  parameters.maxConcurrentSessions ??
  services.database.defaultAccountSessions ??
  defaultAdmissionCaps.defaultAccountSessions;

/** The plan a preview shows and its confirmation finds again, and the hash pi's approval must match. */
const withDigest = (
  actorId: string,
  parameters: ConnectionSystemPreviewParameters,
  planned: PlannedIntegrations & {
    readonly items: readonly [SetupItem, SetupItem];
  },
) => ({
  expected: planned.executableSha256,
  plan: {
    inputDigest: inputDigestOf(actorId, parameters, planned),
    ...(planned.integrations === undefined
      ? {}
      : { integrations: planned.integrations }),
    items: planned.items,
  },
});

const planSetup = (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemPreviewParameters,
) =>
  // Preview and confirm plan from sign-in, endpoint and binary. The worker
  // prompt renders (~0.1 s) change no step, so setup skips them.
  Effect.map(
    Effect.all(
      [
        detectBoth(services, { workerPrompt: false }),
        planIntegrations(services, parameters),
      ],
      { concurrency: 2 },
    ),
    ([[claude, codex], planned]) => {
      const sessions = sessionsOf(services, parameters);
      return withDigest(actorId, parameters, {
        ...planned,
        items: [planItem(claude, sessions), planItem(codex, sessions)],
      });
    },
  );

export const previewSystemConnections = Effect.fn(
  "Connection.previewSystemSetup",
)(function* (
  services: SystemSetupServices,
  actorId: string,
  parameters: ConnectionSystemPreviewParameters,
): Effect.fn.Return<ConnectionSystemPreviewResult, NodeRuntimeError> {
  const { plan } = yield* planSetup(services, actorId, parameters);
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
    ...(parameters.includeIntegrations === true
      ? { includeIntegrations: true }
      : {}),
    ...(parameters.maxConcurrentSessions === undefined
      ? {}
      : { maxConcurrentSessions: parameters.maxConcurrentSessions }),
    method: "connection.system.preview",
  };
});

type CommandIds = { readonly apply: string; readonly plan: string };

/** Not retryable: the confirmation spent its proof; a new preview shows what changed. */
const changedSincePreview = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The installed CLIs or Maia's accounts changed since the preview; run setup again.",
  );

const approveCodex = Effect.fn("Connection.approveSystemCodex")(function* (
  services: SystemSetupServices,
  commandIds: CommandIds,
) {
  const planned = yield* parsed(
    integrationPlanCodexResultSchema,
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
  const applied = yield* parsed(
    integrationApplyCodexResultSchema,
    yield* services.integration(
      { method: "integration.apply.codex", parameters },
      commandIds.apply,
    ),
  );
  return applied.receipt;
});

const approveClaudeCode = Effect.fn("Connection.approveSystemClaudeCode")(
  function* (services: SystemSetupServices, commandIds: CommandIds) {
    const planned = yield* parsed(
      integrationPlanClaudeCodeResultSchema,
      yield* services.integration(
        {
          method: "integration.plan.claude-code",
          parameters: { integration: EXECUTOR_IDS.claudeCode },
        },
        commandIds.plan,
      ),
    );
    const parameters = {
      commandId: commandIds.apply,
      planId: planned.plan.planId,
    };
    const applied = yield* parsed(
      integrationApplyClaudeCodeResultSchema,
      yield* services.integration(
        { method: "integration.apply.claude-code", parameters },
        commandIds.apply,
      ),
    );
    return applied.receipt;
  },
);

/** Applies pi's approval to the binary the preview hashed, and refuses any other. */
const approvePi = Effect.fn("Connection.approveSystemPi")(function* (
  services: SystemSetupServices,
  commandIds: CommandIds,
  expectedSha256?: string,
) {
  const planned = yield* parsed(
    integrationPlanPiResultSchema,
    yield* services.integration(
      {
        method: "integration.plan.pi",
        parameters: { integration: EXECUTOR_IDS.pi },
      },
      commandIds.plan,
    ),
  );
  if (planned.plan.target.executableSha256 !== expectedSha256)
    return yield* Effect.fail(changedSincePreview());
  const parameters = {
    commandId: commandIds.apply,
    planId: planned.plan.planId,
  };
  const applied = yield* parsed(
    integrationApplyPiResultSchema,
    yield* services.integration(
      { method: "integration.apply.pi", parameters },
      commandIds.apply,
    ),
  );
  return applied.receipt;
});

const commandIdsOf = (
  commandId: string,
  executor: ApprovedExecutor,
): CommandIds => ({
  apply: derivedCommandId(commandId, executor, "approve"),
  plan: derivedCommandId(commandId, executor, "plan"),
});

/** Plans and applies the approval as `maia integration apply <executor>` would; pi needs its previewed hash, so it fails here. */
export const approve = (
  services: SystemSetupServices,
  commandId: string,
  executor: ApprovedExecutor,
) => {
  const commandIds = commandIdsOf(commandId, executor);
  if (executor === EXECUTOR_IDS.pi) return approvePi(services, commandIds);
  return executor === EXECUTOR_IDS.codex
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
