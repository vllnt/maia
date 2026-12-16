import type { Approval, ApprovalQuestion } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { SessionItemSink } from "../../session/stream/index.js";

/**
 * What a request asks, as a Project's tool rules read it: the command it
 * runs, or the files it writes. A request without one meets no rule.
 */
export type ApprovalSubject =
  | { readonly command: string; readonly kind: "command" }
  | { readonly kind: "file_change"; readonly paths: readonly string[] };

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
> & { readonly subject?: ApprovalSubject };

/** What the adapter tells the vendor: anything but a person's yes denies. */
export type WorkerApprovalOutcome =
  | {
      readonly answer: string;
      /** Each question's answer, in order, when the request named its questions. */
      readonly answers?: readonly (readonly string[])[];
      readonly decision: "answer";
    }
  | { readonly decision: "approve"; readonly forSession: boolean }
  | {
      readonly decision: "deny";
      /** The words the person who declined wrote for the agent, when they wrote any. */
      readonly feedback?: string;
      readonly reason: string;
    };

/**
 * The message that hands a person's decline feedback to the running turn,
 * for an executor whose reply to the request carries no text of its own;
 * none when the outcome is no decline with feedback.
 */
export const declineFeedbackMessage = (
  outcome: undefined | WorkerApprovalOutcome,
): string | undefined =>
  outcome?.decision === "deny" && outcome.feedback !== undefined
    ? `I declined that request. My feedback: ${outcome.feedback}`
    : undefined;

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

/** How Claude Code and Codex mark the option they recommend: a label suffix. */
const RECOMMENDED_SUFFIX = /\s*\(recommended\)\s*$/iu;

type WorkerOption = {
  readonly description?: string | undefined;
  readonly label: string;
};

/** The first option whose label carries the suffix, moved first and marked, its label without it. */
const recommendedFirst = (
  options: readonly WorkerOption[],
): readonly (WorkerOption & { readonly recommended?: true })[] => {
  const at = options.findIndex(
    ({ label }) =>
      RECOMMENDED_SUFFIX.test(label) &&
      label.replace(RECOMMENDED_SUFFIX, "") !== "",
  );
  const picked = options[at];
  if (picked === undefined) return options;
  return [
    {
      ...picked,
      label: picked.label.replace(RECOMMENDED_SUFFIX, ""),
      recommended: true,
    },
    ...options.filter((_, index) => index !== at),
  ];
};

/**
 * A question's options as a request names them, numbered from 1, with each
 * description the worker gave and the one it recommends first; none when it
 * offers fewer than 2 or more than 8, so the person answers in their own
 * words.
 */
export const questionOptionsOf = (
  options: readonly WorkerOption[],
): Pick<ApprovalQuestion, "options"> =>
  options.length >= 2 && options.length <= 8
    ? {
        options: recommendedFirst(options).map(
          ({ description, label, recommended }, index) => ({
            ...(description === undefined || description.trim() === ""
              ? {}
              : { description }),
            label,
            optionId: `option_${String(index + 1)}`,
            ...(recommended === undefined ? {} : { recommended }),
          }),
        ),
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
