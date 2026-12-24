import type {
  ConnectionSystemPreviewParameters,
  ConnectionSystemPreviewResult,
  DetectedExecutor,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { defaultAdmissionCaps } from "../../../configuration/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { SystemSetupState } from "../../index.js";

import { detectBoth, detectPi } from "./detect.js";
import {
  type Detected,
  type DetectedPi,
  type IntegrationItem,
  type SetupItem,
  sha256,
  type SkipReason,
  type SystemSetupServices,
} from "./services.js";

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

export const planSetup = (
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
