import { createHash } from "node:crypto";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

export type RunLedgerRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `run.ledger.${string}` }
>;
export type RunLedgerMutationRequest = Extract<
  RunLedgerRequest,
  {
    readonly method:
      | "run.ledger.create"
      | "run.ledger.task.dispatch"
      | "run.ledger.task.settle";
  }
>;
export type RunLedgerResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `run.ledger.${string}` }
>;

export const isRunLedgerRequest = (
  request: LocalNodeRequestPayload,
): request is RunLedgerRequest => request.method.startsWith("run.ledger.");

/** Who records the ledger: the operator's actor, as for every receipt. */
export type RunLedgerActor = { readonly actorId: string };

export type RunLedgerCommandIdentity = {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: RunLedgerMutationRequest["method"];
  readonly requestDigest: string;
};

type CreateRequest = Extract<
  RunLedgerMutationRequest,
  { readonly method: "run.ledger.create" }
>;
type SettleRequest = Extract<
  RunLedgerMutationRequest,
  { readonly method: "run.ledger.task.settle" }
>;

const canonicalGraph = ({ parameters }: CreateRequest): unknown => [
  parameters.workspaceId,
  parameters.tasks.map((task) => [
    task.clientKey,
    [...task.dependsOn],
    task.objective,
  ]),
];

const canonicalSettlement = ({ parameters }: SettleRequest): unknown => [
  parameters.runId,
  parameters.taskId,
  parameters.expectedTaskRevision,
  parameters.sessionId,
  parameters.turnId ?? "",
  parameters.outcome,
  parameters.evidence,
];

const canonicalInput = (request: RunLedgerMutationRequest): unknown => {
  switch (request.method) {
    case "run.ledger.create":
      return canonicalGraph(request);
    case "run.ledger.task.dispatch":
      return [
        request.parameters.runId,
        request.parameters.taskId,
        request.parameters.expectedTaskRevision,
        request.parameters.sessionId,
        request.parameters.expectedSessionRevision,
      ];
    case "run.ledger.task.settle":
      return canonicalSettlement(request);
  }
};

/** Binds a command id to the actor, method and exact input: a retry replays, a reuse conflicts. */
export const runLedgerCommandIdentity = (
  actorId: string,
  request: RunLedgerMutationRequest,
): RunLedgerCommandIdentity => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(JSON.stringify([request.method, actorId, canonicalInput(request)]))
    .digest("hex"),
});

/**
 * The turn a dispatch queues carries its own turn.send receipt under a
 * command id derived from the dispatch, so a retried dispatch never queues a
 * second turn.
 */
export const dispatchTurnCommandId = (dispatchCommandId: string): string =>
  `run_dispatch_turn_${createHash("sha256").update(dispatchCommandId).digest("hex").slice(0, 40)}`;
