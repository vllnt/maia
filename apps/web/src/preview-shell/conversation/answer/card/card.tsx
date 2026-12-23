"use client";

import { type KeyboardEvent, useId, useRef } from "react";

import type { AnswerOption } from "../../..";
import { type Answer, answerOf, orderedOptions, rowOfKey } from "../answer";

import { useAnswerDraft } from "./draft";
import { CardFoot, FreeRow, OptionRow, QuestionHead } from "./rows";

export type AnswerCardProps = {
  /** The request the card answers: under a conversation, its pick outlives the card's remount. */
  readonly draftKey?: string;
  readonly onAnswer: (answer: Answer) => void;
  /** The answers on offer, as the Session asked them. */
  readonly options: readonly AnswerOption[];
  readonly question: string;
  /** The id of the option to suggest; it lists first. */
  readonly recommended?: string;
};

/**
 * A Session's question, answered in place: numbered options, a recommended
 * one first, and a last row for the person's own words. A number key picks a
 * row while focus is in the card, and Enter sends. It never opens a modal and
 * answers nothing from outside the card. The conversation and the Sessions
 * panel share it.
 */
export const AnswerCard = ({
  draftKey,
  onAnswer,
  options,
  question,
  recommended,
}: AnswerCardProps) => {
  const name = useId();
  const free = useRef<HTMLInputElement>(null);
  const { row, setRow, setTyped, typed } = useAnswerDraft(draftKey);
  const list = orderedOptions(options, recommended);
  const answer = answerOf(list, row, typed);
  const select = (next: number) => {
    setRow(next);
    if (next === list.length) free.current?.focus();
  };
  const pickByNumber = (event: KeyboardEvent<HTMLInputElement>) => {
    const next = rowOfKey(event.key, list.length + 1);
    if (next === undefined) return;
    event.preventDefault();
    select(next);
  };
  return (
    <form
      aria-label="Question"
      className="rounded-[var(--shell-bubble-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (answer !== undefined) onAnswer(answer);
      }}
    >
      <QuestionHead question={question} />
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">Answers</legend>
        {list.map((option, index) => (
          <OptionRow
            checked={row === index}
            key={option.id}
            name={name}
            number={index + 1}
            onKeyDown={pickByNumber}
            onSelect={() => {
              select(index);
            }}
            option={option}
            recommended={option.id === recommended}
          />
        ))}
        <FreeRow
          checked={row === list.length}
          inputRef={free}
          name={name}
          number={list.length + 1}
          onKeyDown={pickByNumber}
          onSelect={() => {
            setRow(list.length);
          }}
          onType={setTyped}
          value={typed}
        />
      </fieldset>
      <CardFoot ready={answer !== undefined} />
    </form>
  );
};
