import type { Approval, ApprovalQuestion } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { SessionItemSink } from "../../session/stream/index.js";

/** One request a worker's harness raises for a person during a turn. */
export type WorkerApprovalAsk = Pick<
  Approval,
  | "executor"
  | "forSessionOffered"
  | "kind"
  | "options"
  | "questions"
  | "reason"
  | "sessionId"
  | "summary"
  | "turnId"
  | "workspaceId"
>;

/** What the adapter tells the vendor: anything but a person's yes denies. */
export type WorkerApprovalOutcome =
  | {
      readonly answer: string;
      /** Each question's answer, in order, when the request named its questions. */
      readonly answers?: readonly (readonly string[])[];
      readonly decision: "answer";
    }
  | { readonly decision: "approve"; readonly forSession: boolean }
  | { readonly decision: "deny"; readonly reason: string };

/**
 * The Node's hold on worker requests: `ask` records the request, shows it as
 * an `approval_request` item and waits for a person, its expiry or the end
 * of the Session or turn. It never fails; a failure denies.
 */
export type WorkerApprovals = {
  readonly ask: (
    request: WorkerApprovalAsk,
    items?: SessionItemSink,
  ) => Effect.Effect<WorkerApprovalOutcome>;
};

/**
 * A question's options as a request names them, numbered from 1, with each
 * description the worker gave; none when it offers fewer than 2 or more
 * than 8, so the person answers in their own words.
 */
export const questionOptionsOf = (
  options: readonly {
    readonly description?: string | undefined;
    readonly label: string;
  }[],
): Pick<ApprovalQuestion, "options"> =>
  options.length >= 2 && options.length <= 8
    ? {
        options: options.map(({ description, label }, index) => ({
          ...(description === undefined || description.trim() === ""
            ? {}
            : { description }),
          label,
          optionId: `option_${String(index + 1)}`,
        })),
      }
    : {};

/** A question's header as a request names it; none for an empty one, as `questionOptionsOf` drops an empty description. */
export const questionHeaderOf = (
  header: string,
): Pick<ApprovalQuestion, "header"> => (header.trim() === "" ? {} : { header });

/**
 * The request's `options` and `summary` for a client that reads one
 * question: the sole question's options, without descriptions, when it
 * takes one answer; every header and question as the summary.
 */
export const firstQuestionFields = (
  questions: readonly ApprovalQuestion[],
): Pick<WorkerApprovalAsk, "options" | "summary"> => {
  const [only] = questions;
  const options =
    questions.length === 1 && only?.multiSelect !== true
      ? only?.options?.map(({ label, optionId }) => ({ label, optionId }))
      : undefined;
  return {
    ...(options === undefined ? {} : { options }),
    summary: questions
      .map(({ header, question }) =>
        header === undefined ? question : `${header}\n${question}`,
      )
      .join("\n\n"),
  };
};
