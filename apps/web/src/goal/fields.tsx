"use client";

import {
  Button,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Textarea,
} from "@vllnt/ui";

import type { DodRow, GoalDraft } from "./draft";

/** One definition-of-done line: its text, the command that checks it and the button that removes it. */
const DodLine = ({
  disabled,
  index,
  onChange,
  onRemove,
  row,
}: {
  readonly disabled: boolean;
  readonly index: number;
  readonly onChange: (row: DodRow) => void;
  readonly onRemove: () => void;
  readonly row: DodRow;
}) => {
  const number = String(index + 1);
  return (
    <li className="grid grid-cols-[1fr_auto] gap-1">
      <Input
        aria-label={`Line ${number}`}
        className="h-7 font-mono text-xs"
        disabled={disabled}
        onChange={(event) => {
          onChange({ ...row, text: event.target.value });
        }}
        placeholder="Tests pass."
        value={row.text}
      />
      <Button
        aria-label={`Remove line ${number}`}
        disabled={disabled}
        onClick={onRemove}
        size="sm"
        type="button"
        variant="ghost"
      >
        Remove
      </Button>
      <Input
        aria-label={`Check of line ${number}`}
        className="col-span-2 h-7 font-mono text-xs"
        disabled={disabled}
        onChange={(event) => {
          onChange({ ...row, check: event.target.value });
        }}
        placeholder="Check: pnpm test"
        value={row.check}
      />
    </li>
  );
};

/**
 * A goal's text and its definition of done, a line at a time with the
 * command that checks each. The Session runs the checks; the Node never does.
 */
export const GoalFields = ({
  disabled,
  draft,
  onChange,
  problem,
}: {
  readonly disabled: boolean;
  readonly draft: GoalDraft;
  readonly onChange: (draft: GoalDraft) => void;
  readonly problem?: string;
}) => {
  const rows = (dod: readonly DodRow[]) => {
    onChange({ ...draft, dod });
  };
  return (
    <Field invalid={problem !== undefined}>
      <FieldLabel>Goal</FieldLabel>
      <FieldControl>
        <Textarea
          className="min-h-16 resize-y font-mono text-xs"
          disabled={disabled}
          onChange={(event) => {
            onChange({ ...draft, text: event.target.value });
          }}
          rows={3}
          value={draft.text}
        />
      </FieldControl>
      <ol aria-label="Definition of done" className="grid gap-2">
        {draft.dod.map((row, index) => (
          <DodLine
            disabled={disabled}
            index={index}
            // The rows have no identity of their own, and a removal re-renders them all.
            key={index}
            onChange={(changed) => {
              rows(
                draft.dod.map((each, at) => (at === index ? changed : each)),
              );
            }}
            onRemove={() => {
              rows(draft.dod.filter((_, at) => at !== index));
            }}
            row={row}
          />
        ))}
      </ol>
      <Button
        className="justify-self-start"
        disabled={disabled}
        onClick={() => {
          rows([...draft.dod, { check: "", text: "" }]);
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        Add a definition-of-done line
      </Button>
      <FieldDescription>
        Each line may name the command that checks it. The Session runs it; the
        Node never does.
      </FieldDescription>
      <FieldError>{problem}</FieldError>
    </Field>
  );
};
