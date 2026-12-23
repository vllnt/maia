"use client";

import type { PendingRequest, RequestReply } from "../answer";
import { ApprovalCard } from "../answer";

import { AnswerCard } from "./card";
import { QuestionsCard } from "./questions-card";

/** The card's `recommended` prop: the id of the option the worker recommends, when it named one. */
const recommendedOf = (
  options: readonly { readonly id: string; readonly recommended?: true }[],
): { readonly recommended?: string } => {
  const recommended = options.find((option) => option.recommended === true);
  return recommended === undefined ? {} : { recommended: recommended.id };
};

/**
 * The request a Session waits on, answered in the chat: an approval card,
 * the question card with the Node's options and a row for the person's own
 * words, or a card of up to four questions answered at once.
 */
export const RequestCard = ({
  onReply,
  request,
}: {
  readonly onReply: (reply: RequestReply) => void;
  readonly request: PendingRequest;
}) =>
  request.kind === "approval" ? (
    <ApprovalCard
      forSession={request.forSession}
      onReply={onReply}
      summary={request.summary}
      {...(request.asker === undefined ? {} : { asker: request.asker })}
      {...(request.detail === undefined ? {} : { detail: request.detail })}
      {...(request.input === undefined ? {} : { input: request.input })}
      {...(request.requestKind === undefined
        ? {}
        : { requestKind: request.requestKind })}
    />
  ) : request.questions === undefined ? (
    <AnswerCard
      draftKey={request.id}
      onAnswer={(answer) => {
        onReply({ answer, kind: "answer" });
      }}
      options={request.options}
      {...recommendedOf(request.options)}
      question={
        request.detail === undefined
          ? request.summary
          : `${request.summary}\n\n${request.detail}`
      }
    />
  ) : (
    <QuestionsCard
      onAnswers={(answers) => {
        onReply({ answers, kind: "answers" });
      }}
      questions={request.questions}
    />
  );
