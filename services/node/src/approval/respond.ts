import type { DatabaseSync } from "node:sqlite";

import {
  answerTextOf,
  type Approval,
  type ApprovalRespondParameters,
  approvalSchema,
} from "@maiaos/protocol";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  type ApprovalCommit,
  commitApproval,
  hashApprovalInput,
  readApproval,
  writeApprovalRecord,
} from "./records.js";

export type ApprovalRespondMethod = "approval.respond" | "inbox.respond";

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
  requireMatchedAnswers(approval, parameters);
};

/** Refuses answers that do not fit the questions the request names. */
const requireMatchedAnswers = (
  approval: Approval,
  parameters: ApprovalRespondParameters,
): void => {
  const unmatched = unmatchedAnswers(approval, parameters);
  if (unmatched !== undefined)
    throw makeNodeRuntimeError("frame_invalid", unmatched);
};

/**
 * Why the answers do not fit the questions a request names, if they do not:
 * one answer per question, one entry for a single-select question, and none
 * for a request that names no questions. A request of more than one
 * question takes answers; a single question may take the answer text alone.
 */
const unmatchedAnswers = (
  { questions }: Approval,
  { answers, decision }: ApprovalRespondParameters,
): string | undefined => {
  if (decision !== "answer") return undefined;
  if (questions === undefined)
    return answers === undefined
      ? undefined
      : "This request names no questions; send the answer text alone.";
  if (answers === undefined)
    return questions.length > 1
      ? `This request asks ${String(questions.length)} questions; answer each one.`
      : undefined;
  if (answers.length !== questions.length)
    return `This request asks ${String(questions.length)} questions; send one answer for each.`;
  const single = questions.findIndex(
    (question, index) =>
      question.multiSelect !== true && (answers[index]?.length ?? 0) > 1,
  );
  return single === -1
    ? undefined
    : `Question ${String(single + 1)} takes one answer.`;
};

/**
 * The answer text the inbox and history keep: with answers to named
 * questions, the Node's own reading of them, so it never differs from what
 * the worker gets.
 */
const recordedAnswer = (
  { questions }: Approval,
  { answer, answers }: ApprovalRespondParameters,
): string | undefined =>
  answers === undefined || questions === undefined
    ? answer
    : answerTextOf(questions, answers);

const resolved = (
  current: Approval,
  { actorId, now, parameters }: RespondInput,
  guardRevision: string | undefined,
): Approval => {
  const { answers, decision, reason } = parameters;
  const answer = recordedAnswer(current, parameters);
  return approvalSchema.parse({
    ...current,
    resolution: {
      actorId,
      ...(answer === undefined ? {} : { answer }),
      ...(answers === undefined ? {} : { answers }),
      ...(decision === "approve_for_session" ? { forSession: true } : {}),
      ...(guardRevision === undefined ? {} : { guardRevision }),
      ...(reason === undefined ? {} : { reason }),
      resolvedAt: now,
    },
    revision: "2",
    status: statusFor(parameters),
  });
};

/**
 * Admits an answer that is not a person's, inside the writer's critical
 * section: it returns the Project guard revision that grants it or throws.
 * An absent approval is its to refuse, so an unknown id reads like any other
 * refusal.
 */
export type ApprovalAuthorization = (
  database: DatabaseSync,
  approval: Approval | undefined,
) => string;

type RespondInput = {
  readonly actorId: string;
  readonly authorize?: ApprovalAuthorization;
  /** The operation whose receipt names the decision: `approval.respond`, or `inbox.respond` through an inbox item. */
  readonly method: ApprovalRespondMethod;
  readonly now: string;
  readonly parameters: ApprovalRespondParameters;
  /** Hears of a stored record it cannot read; an authorization refuses it like an unknown approval. */
  readonly unreadable?: (error: NodeRuntimeError) => void;
};

/**
 * What a command ID binds: a retry with other answers is a conflict. A
 * decision without `answers` keeps the digest it always had.
 */
const respondDigest = (parameters: ApprovalRespondParameters): string =>
  hashApprovalInput([
    parameters.approvalId,
    parameters.requestDigest,
    parameters.decision,
    parameters.reason,
    parameters.answer,
    ...(parameters.answers === undefined ? [] : [parameters.answers]),
  ]);

export type ApprovalResolution = {
  readonly approval: Approval;
  readonly persisted: PersistedCommandResult;
};

const approvalNotFound = () =>
  makeNodeRuntimeError("resource_not_found", "The approval was not found.");

const commitAnswer = (
  database: DatabaseSync,
  {
    approval,
    command,
    now,
  }: {
    readonly approval: Approval;
    readonly command: Omit<ApprovalCommit, "approval">;
    readonly now: string;
  },
) =>
  commitApproval(
    database,
    { ...command, approval },
    {
      mutate: () => {
        writeApprovalRecord(database, approval);
      },
      now,
    },
  );

/** The approval, or `undefined` for an unknown or unreadable one when an authorization is to refuse it. */
const readForAnswer = (
  database: DatabaseSync,
  { authorize, parameters, unreadable }: RespondInput,
): Approval | undefined => {
  try {
    return readApproval(database, parameters.approvalId);
  } catch (error) {
    if (authorize !== undefined && error instanceof NodeRuntimeError) {
      if (error.code === "storage_corrupt") unreadable?.(error);
      if (
        error.code === "resource_not_found" ||
        error.code === "storage_corrupt"
      )
        return undefined;
    }
    throw error;
  }
};

/**
 * A decision bound to the digest the actor read and to the actor. A retry
 * with the same command id replays its receipt; any other decision on a
 * resolved request is `approval_closed`. An authorization runs first, before
 * the replay and every other check of the request, so a refusal reveals
 * nothing and a reused command ID cannot tell a refused caller from another.
 */
export const respondToApproval = (
  database: DatabaseSync,
  input: RespondInput,
): ApprovalResolution => {
  const { actorId, authorize, method, now, parameters } = input;
  const current = readForAnswer(database, input);
  const guardRevision = authorize?.(database, current);
  const command = {
    actorId,
    commandId: parameters.commandId,
    method,
    requestDigest: respondDigest(parameters),
  };
  const replayed = findPersistedCommand(database, command);
  if (replayed !== undefined && current !== undefined)
    return { approval: current, persisted: replayed };
  if (current === undefined) throw approvalNotFound();
  requireOpen(current, parameters, now);
  const approval = resolved(current, input, guardRevision);
  const persisted = commitAnswer(database, { approval, command, now });
  return { approval, persisted };
};
