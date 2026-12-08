import type { AnswerOption } from "../..";

import type { Answer } from "./answer";
import type { AskedQuestion } from "./questions";

/**
 * What a Session waits on, as the chat answers it inline: an approval of a
 * command, a file change or a tool call, or a question (a worker's question
 * or a Maia interaction), with the options the Node offered.
 */
export type PendingRequest =
  | {
      /** Who asks, by name: the agent (executor) that holds the request open. */
      readonly asker?: string;
      /** The reason the Node gave: the rule that fired, or the worker's own explanation. */
      readonly detail?: string;
      /** Whether "Approve for this Session" applies to the rest of the Session. */
      readonly forSession: boolean;
      readonly id: string;
      readonly kind: "approval";
      /** The kind of request: a command, a change to files or a tool call. */
      readonly requestKind?: ApprovalRequestKind;
      /** The exact command, patch summary or tool call the person reads. */
      readonly summary: string;
    }
  | {
      readonly detail?: string;
      readonly id: string;
      readonly kind: "question";
      /** The answers on offer; none asks for the person's own words. */
      readonly options: readonly AnswerOption[];
      /** Up to four questions at once, or one that takes more than one option: each answered on its own. */
      readonly questions?: readonly AskedQuestion[];
      readonly summary: string;
    };

/** What a request asks to do, as the Node names it, and an operation a bot proposes. */
export type ApprovalRequestKind =
  "command" | "file_change" | "operation" | "tool";

/** What the person decided: approve (for this request or the whole Session), deny (with their feedback), an answer, or each question's answers. */
export type RequestReply =
  | { readonly answer: Answer; readonly kind: "answer" }
  | {
      readonly answers: readonly (readonly string[])[];
      readonly kind: "answers";
    }
  | { readonly forSession: boolean; readonly kind: "approve" }
  | {
      readonly kind: "deny";
      /** The person's feedback: the worker reads it as the reason for the decline. */
      readonly reason?: string;
    };
