"use client";

import { useId, useState } from "react";

import {
  answersOf,
  type AskedQuestion,
  OTHER,
  pickedOf,
  type Picks,
} from "./questions";
import { CardFoot, FreeRow, OptionRow, QuestionHead } from "./rows";

export type QuestionsCardProps = {
  readonly onAnswers: (answers: readonly (readonly string[])[]) => void;
  readonly questions: readonly AskedQuestion[];
};

type GroupProps = {
  readonly onPick: (id: string, keep?: boolean) => void;
  readonly onType: (value: string) => void;
  readonly picked: ReadonlySet<string>;
  readonly question: AskedQuestion;
  readonly typed: string;
};

/** Number keys pick a row in a card that asks one question alone. */
const noKeys = () => {
  // A card of up to four questions has no single row a number names.
};

const META =
  "block text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** One question: its header, its text, its options and a row for the person's own words. */
const QuestionGroup = ({
  onPick,
  onType,
  picked,
  question,
  typed,
}: GroupProps) => {
  const name = useId();
  const type = question.multiSelect ? "checkbox" : "radio";
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0 pt-2">
      <legend className="px-3 pb-1 text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]">
        {question.header === undefined ? null : (
          <span className={META}>{question.header}</span>
        )}
        <span className="block break-words">{question.question}</span>
        {question.multiSelect ? (
          <span className={META}>Pick one or more</span>
        ) : null}
      </legend>
      {question.options.map((option, index) => (
        <OptionRow
          checked={picked.has(option.id)}
          key={option.id}
          name={name}
          number={index + 1}
          onKeyDown={noKeys}
          onSelect={() => {
            onPick(option.id);
          }}
          option={option}
          recommended={option.recommended === true}
          type={type}
        />
      ))}
      <FreeRow
        checked={picked.has(OTHER)}
        name={name}
        number={question.options.length + 1}
        onFocus={() => {
          onPick(OTHER, true);
        }}
        onKeyDown={noKeys}
        onSelect={() => {
          onPick(OTHER);
        }}
        onType={onType}
        type={type}
        value={typed}
      />
    </fieldset>
  );
};

/**
 * A worker's questions asked at once, answered in place: each question with
 * its options and their descriptions, a checkbox for each option where the
 * question takes more than one, and a row for the person's own words. One press
 * sends every answer. The conversation and the Inbox share it.
 */
export const QuestionsCard = ({ onAnswers, questions }: QuestionsCardProps) => {
  const [picks, setPicks] = useState<Picks>(() =>
    questions.map(() => new Set<string>()),
  );
  const [typed, setTyped] = useState<readonly string[]>(() =>
    questions.map(() => ""),
  );
  const answers = answersOf(questions, picks, typed);
  return (
    <form
      aria-label="Questions"
      className="rounded-[var(--shell-bubble-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (answers !== undefined) onAnswers(answers);
      }}
    >
      <QuestionHead
        question={
          questions.length === 1
            ? "One question"
            : `${String(questions.length)} questions`
        }
        title="Waiting for your answers"
      />
      {questions.map((question, index) => (
        <QuestionGroup
          key={question.question}
          onPick={(id, keep) => {
            setPicks((current) =>
              pickedOf(
                current,
                { index, multiSelect: question.multiSelect },
                keep === undefined ? { id } : { id, keep },
              ),
            );
          }}
          onType={(value) => {
            setTyped((current) =>
              current.map((text, at) => (at === index ? value : text)),
            );
          }}
          picked={picks[index] ?? new Set()}
          question={question}
          typed={typed[index] ?? ""}
        />
      ))}
      <CardFoot
        hint="Answer every question, then send"
        ready={answers !== undefined}
        send="Send answers"
      />
    </form>
  );
};
