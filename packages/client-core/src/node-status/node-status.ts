import {
  type LocalNodeClient,
  type LocalNodeStatusResult,
  MaiaClientError,
} from "@maiaos/sdk";
import { Effect } from "effect";

export type NodeStatusClientErrorReason =
  | "bounds_exceeded"
  | "cancelled"
  | "denied"
  | "offline"
  | "protocol_rejected"
  | "timed_out";

export class NodeStatusClientError extends Error {
  readonly _tag = "NodeStatusClientError";
  readonly operation = "node.status";
  readonly reason: NodeStatusClientErrorReason;

  constructor(input: {
    readonly message: string;
    readonly reason: NodeStatusClientErrorReason;
  }) {
    super(input.message);
    this.name = "NodeStatusClientError";
    this.reason = input.reason;
  }
}

export type NodeStatusSnapshot = {
  readonly instanceId: string;
  readonly lifecycle: LocalNodeStatusResult["lifecycle"];
  readonly processResources: {
    readonly activeTrees: number;
    readonly admission: LocalNodeStatusResult["processResources"]["admission"];
    readonly cleanupUnknownTrees: number;
    readonly nextStep: LocalNodeStatusResult["processResources"]["nextStep"];
    readonly pressure: LocalNodeStatusResult["processResources"]["pressure"];
  };
  readonly profile: string;
  readonly startedAt: string;
  readonly storage: LocalNodeStatusResult["storage"];
};

export type NodeStatusClientService = {
  readonly read: () => Effect.Effect<NodeStatusSnapshot, NodeStatusClientError>;
};

export type NodeStatusPlatform = {
  readonly availability: "desktop-local" | "unavailable";
  readonly service: NodeStatusClientService;
};

export const projectNodeStatus = (
  status: LocalNodeStatusResult,
): NodeStatusSnapshot => ({
  instanceId: status.instanceId,
  lifecycle: status.lifecycle,
  processResources: {
    activeTrees: status.processResources.activeTrees,
    admission: status.processResources.admission,
    cleanupUnknownTrees: status.processResources.cleanupUnknownTrees,
    nextStep: status.processResources.nextStep,
    pressure: status.processResources.pressure,
  },
  profile: status.profile,
  startedAt: status.startedAt,
  storage: status.storage,
});

let messageSequence = 0;

const nextMessageId = (): string => {
  messageSequence = (messageSequence + 1) % 1_000_000_000;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "");
  return `desktop_node_status_${random ?? `${Date.now().toString(36)}_${String(messageSequence)}`}`;
};

const nestedNativeReason = (error: MaiaClientError): unknown => {
  if (error.cause === null || typeof error.cause !== "object") return undefined;
  const direct = Reflect.get(error.cause, "reason");
  if (direct !== undefined) return direct;
  const nested = Reflect.get(error.cause, "cause");
  return nested !== null && typeof nested === "object"
    ? Reflect.get(nested, "reason")
    : undefined;
};

const reasonFromError = (error: unknown): NodeStatusClientErrorReason => {
  if (!(error instanceof MaiaClientError)) return "offline";
  const reason = nestedNativeReason(error);
  if (reason === "bounds_exceeded" || reason === "saturated")
    return "bounds_exceeded";
  if (reason === "cancelled_before_dispatch" || error.code === "cancelled")
    return "cancelled";
  if (reason === "deadline_before_dispatch" || reason === "outcome_unknown")
    return "timed_out";
  if (
    reason === "credential_invalid" ||
    reason === "discovery_invalid" ||
    reason === "endpoint_invalid" ||
    reason === "platform_unsupported" ||
    reason === "request_denied"
  )
    return "denied";
  if (
    reason === "response_invalid" ||
    error.code === "invalid_request" ||
    error.code === "invalid_response"
  )
    return "protocol_rejected";
  return "offline";
};

const readStatus = (
  client: LocalNodeClient,
): Effect.Effect<NodeStatusSnapshot, NodeStatusClientError> =>
  Effect.tryPromise({
    catch: (error) =>
      new NodeStatusClientError({
        message: "The local Maia node status request failed.",
        reason: reasonFromError(error),
      }),
    try: (signal) =>
      client
        .status({ messageId: nextMessageId(), signal })
        .then(projectNodeStatus),
  }).pipe(
    Effect.timeoutOrElse({
      duration: 5500,
      orElse: () =>
        Effect.fail(
          new NodeStatusClientError({
            message: "The local Maia node status request timed out.",
            reason: "timed_out",
          }),
        ),
    }),
  );

export const makeNodeStatusClientService = (
  client: LocalNodeClient,
): NodeStatusClientService => ({
  read: () => readStatus(client),
});

export const unavailableNodeStatusClient: NodeStatusClientService = {
  read: () =>
    Effect.fail(
      new NodeStatusClientError({
        message:
          "Node status is available only through the reviewed Maia Desktop host.",
        reason: "offline",
      }),
    ),
};
