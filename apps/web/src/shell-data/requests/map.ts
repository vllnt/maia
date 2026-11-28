import type {
  ApprovalRespondParameters,
  ApprovalShowResult,
} from "@maiaos/sdk";

import type {
  PendingRequest,
  RequestReply,
} from "../../preview-shell/conversation/answer";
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
          options: (approval.options ?? []).map(({ label, optionId }) => ({
            id: optionId,
            label,
          })),
          summary: approval.summary,
        }
      : {
          ...detail,
          forSession: approval.forSessionOffered,
          id: approval.approvalId,
          kind: "approval",
          summary: approval.summary,
        };
  return { digest: approval.requestDigest, request, status: "open" };
};

/** The decision fields of `approval.respond` a reply gives: an option answers with its label, as the worker asked it. */
export const decisionOf = (
  reply: RequestReply,
): Pick<ApprovalRespondParameters, "answer" | "decision"> => {
  switch (reply.kind) {
    case "answer":
      return { answer: reply.answer.text, decision: "answer" };
    case "approve":
      return { decision: reply.forSession ? "approve_for_session" : "approve" };
    case "deny":
      return { decision: "deny" };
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

/** The watch counts after a surface starts (`1`) or stops (`-1`) showing `ids`; an id no surface shows goes. */
export const countedOf = (
  counts: ReadonlyMap<string, number>,
  ids: readonly string[],
  step: -1 | 1,
): ReadonlyMap<string, number> => {
  const next = new Map(counts);
  ids.forEach((id) => {
    const count = (next.get(id) ?? 0) + step;
    if (count > 0) next.set(id, count);
    else next.delete(id);
  });
  return next;
};
