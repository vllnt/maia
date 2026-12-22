"use client";

import { useId } from "react";

import { cn } from "@vllnt/ui";

import type { SessionRow } from "../..";
import { type Answer, AnswerCard } from "../../conversation/answer";
import { RequestPeekCard } from "../../requests";

export type InlineAnswerProps = {
  /** Focus moves into the card as it opens: the person opened it with Space. */
  readonly focusOnOpen: boolean;
  /** The person answered a question the data carries in place; the panel passes the answer on. */
  readonly onAnswer: (answer: Answer) => void;
  readonly onToggle: () => void;
  /** Whether the card shows under the row. */
  readonly open: boolean;
  /** The question the data carries; absent, the card reads the request the row waits on. */
  readonly question?: string;
  readonly session: SessionRow;
};

const TOGGLE =
  "inline-flex h-8 w-fit items-center md:h-6 rounded-[var(--radius-control)] border border-[oklch(var(--status-needs-you)/0.6)] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-ring";

/** The action lines up under the title, past the dot and the executor mark. */
const INDENT =
  "pl-[calc(var(--shell-thread-row-pad-x)+var(--shell-thread-dot)+var(--shell-thread-icon)+2*var(--shell-thread-col-gap))]";
/** In a narrow panel the open card takes the row's full width, so its answers do not wrap by word. */
const OPEN_INDENT =
  "pl-[var(--shell-thread-row-pad-x)] md:pl-[calc(var(--shell-thread-row-pad-x)+var(--shell-thread-dot)+var(--shell-thread-icon)+2*var(--shell-thread-col-gap))]";

/** A card's choices in key order: a question's answers, or an approval's decisions. */
const CHOICES = 'input[type="radio"], [data-approval-choice]';

/** The card itself: the request the row waits on, read from the Node, or the question the data carries. */
const Card = ({
  onAnswer,
  question,
  session,
}: Pick<InlineAnswerProps, "onAnswer" | "question" | "session">) => {
  if (session.waitsFor !== undefined)
    return <RequestPeekCard wait={session.waitsFor} />;
  return (
    <AnswerCard
      onAnswer={onAnswer}
      options={session.options ?? []}
      question={question ?? ""}
      {...(session.recommended === undefined
        ? {}
        : { recommended: session.recommended })}
    />
  );
};

/**
 * The Answer action of a needs-you row, and the card it opens in place: the
 * same request card as the conversation shows, with no modal, so the person
 * answers without opening the Session. Space on the row opens it with focus
 * on its first choice, a number key picks a choice and Enter sends it. It sits
 * beside the row's button, never inside it, so nothing nests.
 */
export const InlineAnswer = ({
  focusOnOpen,
  onAnswer,
  onToggle,
  open,
  question,
  session,
}: InlineAnswerProps) => {
  const cardId = useId();
  return (
    <div
      className={cn(
        "flex flex-col items-start gap-y-2 pb-2 pr-[var(--shell-thread-row-pad-x)]",
        open ? OPEN_INDENT : INDENT,
      )}
    >
      <button
        aria-controls={open ? cardId : undefined}
        aria-expanded={open}
        aria-keyshortcuts="Space"
        className={TOGGLE}
        onClick={onToggle}
        type="button"
      >
        {open ? "Hide" : "Answer"}
      </button>
      {open ? (
        <div
          className="w-full"
          id={cardId}
          ref={(element) => {
            // Space puts the focus on the first choice, so a number key and Enter answer.
            if (focusOnOpen)
              element?.querySelector<HTMLElement>(CHOICES)?.focus();
          }}
        >
          <Card
            onAnswer={onAnswer}
            session={session}
            {...(question === undefined ? {} : { question })}
          />
        </div>
      ) : null}
    </div>
  );
};
