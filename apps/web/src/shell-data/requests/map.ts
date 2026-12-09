import {
  answerTextOf,
  type ApprovalRespondParameters,
  type ApprovalShowResult,
} from "@maiaos/sdk";

import {
  type AskedQuestion,
  askOf,
  type PendingRequest,
  type RequestReply,
} from "../../preview-shell/conversation/answer";
import { executorNameOf } from "../../preview-shell/executor-icon";
import type { RequestPeek } from "../../preview-shell/requests";

type Approval = ApprovalShowResult["approval"];

/** One request as the book reads it: held, or the Node's words for why it could not read it. */
export type ReadRequest =
  HeldRequest | { readonly status: "unreadable"; readonly text: string };

/** What the book holds of one approval: the request the person reads, and the digest that binds a reply to it. */
export type HeldRequest =
  | {
      readonly digest: string;
      readonly request: PendingRequest;
      readonly status: "open";
    }
  | { readonly status: "settled" };

type Question = NonNullable<Approval["questions"]>[number];

/** A question as the card asks it: each option's description is its hint. */
const askedOf = (question: Question): AskedQuestion => ({
  ...(question.header === undefined ? {} : { header: question.header }),
  multiSelect: question.multiSelect === true,
  options: (question.options ?? []).map(
    ({ description, label, optionId, recommended }) => ({
      ...(description === undefined ? {} : { hint: description }),
      id: optionId,
      label,
      ...(recommended === undefined ? {} : { recommended }),
    }),
  ),
  question: question.question,
});

/**
 * A question request's answers: one card of its questions when it asks
 * more than one or one takes more than one option; otherwise its one question's
 * options, with their descriptions.
 */
const questionFieldsOf = (
  approval: Approval,
): Pick<
  Extract<PendingRequest, { readonly kind: "question" }>,
  "options" | "questions"
> => {
  const asked = (approval.questions ?? []).map(askedOf);
  const [only] = asked;
  if (asked.length > 1 || only?.multiSelect === true)
    return { options: [], questions: asked };
  return {
    options:
      only?.options ??
      (approval.options ?? []).map(({ label, optionId }) => ({
        id: optionId,
        label,
      })),
  };
};

/**
 * One approval as the shell shows it: a question with the Node's options, or
 * an approval of a command, a change or a tool call. A pending one is open;
 * any other has settled (someone answered or denied it, or it expired or
 * stopped).
 */
export const heldOf = (approval: Approval): HeldRequest => {
  if (approval.status !== "pending") return { status: "settled" };
  const detail =
    approval.reason === undefined ? {} : { detail: approval.reason };
  const request: PendingRequest =
    approval.kind === "question"
      ? {
          ...detail,
          id: approval.approvalId,
          kind: "question",
          ...questionFieldsOf(approval),
          summary: approval.summary,
        }
      : {
          ...detail,
          asker: executorNameOf(approval.executor),
          forSession: approval.forSessionOffered,
          id: approval.approvalId,
          kind: "approval",
          requestKind: approval.kind,
          ...askOf(approval.summary),
        };
  return { digest: approval.requestDigest, request, status: "open" };
};

/**
 * The decision fields of `approval.respond` a reply gives: an option answers
 * with its label, as the worker asked it; each question's answers also go as
 * the one text they read as, over the questions of `request`.
 */
export const decisionOf = (
  reply: RequestReply,
  request?: PendingRequest,
): Pick<
  ApprovalRespondParameters,
  "answer" | "answers" | "decision" | "reason"
> => {
  switch (reply.kind) {
    case "answer":
      return { answer: reply.answer.text, decision: "answer" };
    case "answers":
      return {
        answer: answerTextOf(
          request?.kind === "question" ? (request.questions ?? []) : [],
          reply.answers,
        ),
        answers: reply.answers,
        decision: "answer",
      };
    case "approve":
      return { decision: reply.forSession ? "approve_for_session" : "approve" };
    case "deny":
      return reply.reason === undefined
        ? { decision: "deny" }
        : { decision: "deny", reason: reply.reason };
  }
};

/** What the book knows of one request: its last read, whether the person sent a reply, and the receipt the Node gave for it. */
export type BookEntry = {
  readonly failure?: string;
  readonly read?: ReadRequest;
  readonly receipt?: string;
  readonly sent: boolean;
};

/**
 * Where a request stands for the surfaces: a reply sent hides it at once
 * (until a read shows it settled, or the Node refuses and it opens again
 * with the Node's words); otherwise the last read says. The Node's receipt
 * for the person's reply rides along once it answered.
 */
export const peekOfEntry = ({
  failure,
  read,
  receipt,
  sent,
}: BookEntry): RequestPeek => {
  const receipted = receipt === undefined ? {} : { receipt };
  if (read?.status === "settled") return { ...receipted, status: "settled" };
  if (sent) return { ...receipted, status: "sent" };
  if (read === undefined) return { status: "loading" };
  if (read.status === "unreadable") return read;
  return failure === undefined
    ? { request: read.request, status: "open" }
    : { failure, request: read.request, status: "open" };
};
