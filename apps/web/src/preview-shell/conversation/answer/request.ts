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
      /** The worker's own explanation, when it gave one. */
      readonly detail?: string;
      /** Whether "Approve for this Session" applies to the rest of the Session. */
      readonly forSession: boolean;
      readonly id: string;
      readonly kind: "approval";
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

/** What the person decided: approve (for this request or the whole Session), deny, an answer, or each question's answers. */
export type RequestReply =
  | { readonly answer: Answer; readonly kind: "answer" }
  | {
      readonly answers: readonly (readonly string[])[];
      readonly kind: "answers";
    }
  | { readonly forSession: boolean; readonly kind: "approve" }
  | { readonly kind: "deny" };
