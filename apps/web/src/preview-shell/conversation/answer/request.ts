import type { AnswerOption } from "../..";

import type { Answer } from "./answer";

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
      readonly summary: string;
    };

/** What the person decided: approve (for this request or the whole Session), deny, or an answer. */
export type RequestReply =
  | { readonly answer: Answer; readonly kind: "answer" }
  | { readonly forSession: boolean; readonly kind: "approve" }
  | { readonly kind: "deny" };
