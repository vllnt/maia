"use client";

import { ApprovalCard } from "./approval-card";
import { AnswerCard } from "./card";
import type { PendingRequest, RequestReply } from "./request";

/**
 * The request a Session waits on, answered in the chat: an approval card,
 * or the question card with the Node's options and a row for the person's
 * own words.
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
      {...(request.detail === undefined ? {} : { detail: request.detail })}
    />
  ) : (
    <AnswerCard
      onAnswer={(answer) => {
        onReply({ answer, kind: "answer" });
      }}
      options={request.options}
      question={
        request.detail === undefined
          ? request.summary
          : `${request.summary}\n\n${request.detail}`
      }
    />
  );
