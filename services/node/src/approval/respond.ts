import type { DatabaseSync } from "node:sqlite";

import {
  type Approval,
  type ApprovalRespondParameters,
  approvalSchema,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  commitApproval,
  hashApprovalInput,
  readApproval,
  writeApprovalRecord,
} from "./records.js";

const statusFor = (
  parameters: ApprovalRespondParameters,
): Approval["status"] => {
  if (parameters.decision === "answer") return "answered";
  return parameters.decision === "deny" ? "denied" : "approved";
};

const decisionAllowed = (
  approval: Approval,
  decision: ApprovalRespondParameters["decision"],
): boolean => {
  if (decision === "deny") return true;
  if (approval.kind === "question") return decision === "answer";
  return (
    decision === "approve" ||
    (decision === "approve_for_session" && approval.forSessionOffered)
  );
};

/** A request a person can still decide, as they read it, with a decision it takes. */
const requireOpen = (
  approval: Approval,
  parameters: ApprovalRespondParameters,
  now: string,
): void => {
  if (approval.status !== "pending")
    throw makeNodeRuntimeError(
      "approval_closed",
      `The approval is already ${approval.status}.`,
    );
  if (now >= approval.expiresAt)
    throw makeNodeRuntimeError(
      "approval_expired",
      "The approval expired; the worker was denied.",
    );
  if (approval.requestDigest !== parameters.requestDigest)
    throw makeNodeRuntimeError(
      "approval_request_changed",
      "The request differs from the one you read; show it again.",
    );
  if (!decisionAllowed(approval, parameters.decision))
    throw makeNodeRuntimeError(
      "frame_invalid",
      approval.kind === "question"
        ? "A question takes an answer or a denial."
        : "This request takes approve, deny or, where offered, approve_for_session.",
    );
};

const resolved = (
  current: Approval,
  { actorId, now, parameters }: RespondInput,
): Approval => {
  const { answer, decision, reason } = parameters;
  return approvalSchema.parse({
    ...current,
    resolution: {
      actorId,
      ...(answer === undefined ? {} : { answer }),
      ...(decision === "approve_for_session" ? { forSession: true } : {}),
      ...(reason === undefined ? {} : { reason }),
      resolvedAt: now,
    },
    revision: "2",
    status: statusFor(parameters),
  });
};

type RespondInput = {
  readonly actorId: string;
  readonly now: string;
  readonly parameters: ApprovalRespondParameters;
};

const respondDigest = (parameters: ApprovalRespondParameters): string =>
  hashApprovalInput([
    parameters.approvalId,
    parameters.requestDigest,
    parameters.decision,
    parameters.reason,
    parameters.answer,
  ]);

export type ApprovalResolution = {
  readonly approval: Approval;
  readonly persisted: PersistedCommandResult;
};

/**
 * A person's decision, bound to the digest they read and to their actor. A
 * retry with the same command id replays its receipt; any other decision on
 * a resolved request is `approval_closed`.
 */
export const respondToApproval = (
  database: DatabaseSync,
  input: RespondInput,
): ApprovalResolution => {
  const { actorId, now, parameters } = input;
  const current = readApproval(database, parameters.approvalId);
  const command = {
    actorId,
    commandId: parameters.commandId,
    method: "approval.respond",
    requestDigest: respondDigest(parameters),
  };
  const replayed = findPersistedCommand(database, command);
  if (replayed !== undefined) return { approval: current, persisted: replayed };
  requireOpen(current, parameters, now);
  const approval = resolved(current, input);
  const mutate = () => {
    writeApprovalRecord(database, approval);
  };
  const persisted = commitApproval(
    database,
    { ...command, approval },
    { mutate, now },
  );
  return { approval, persisted };
};
