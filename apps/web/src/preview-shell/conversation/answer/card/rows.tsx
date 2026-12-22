import { MessageCircleQuestion } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";

import type { AnswerOption } from "../../..";

const ROW =
  "flex cursor-pointer items-start gap-x-3 rounded-lg border border-transparent px-3 py-2 has-[:checked]:border-[oklch(var(--shell-composer-border))] has-[:checked]:bg-[oklch(var(--shell-row-hover))] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))]";

const BADGE =
  "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border border-[oklch(var(--shell-composer-border))] text-[length:var(--shell-fs-meta)] leading-none text-[oklch(var(--shell-text-secondary))]";

type RadioProps = {
  readonly checked: boolean;
  readonly name: string;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onSelect: () => void;
  /** A checkbox for a question that takes more than one answer; a radio otherwise. */
  readonly type?: "checkbox" | "radio";
};

/** The row's radio or checkbox; `label` names it when the row's text is a field, not words. */
const Radio = ({
  checked,
  label,
  name,
  onKeyDown,
  onSelect,
  type = "radio",
}: RadioProps & { readonly label?: string }) => (
  <input
    aria-label={label}
    checked={checked}
    className="sr-only"
    name={name}
    onChange={onSelect}
    onKeyDown={onKeyDown}
    type={type}
  />
);

export type OptionRowProps = RadioProps & {
  /** The number the badge shows, and the key that picks the row. */
  readonly number: number;
  readonly option: AnswerOption;
  /** Tags the row "Recommended". */
  readonly recommended: boolean;
};

/** One answer: a number, its label, an optional "Recommended" tag and a muted hint. */
export const OptionRow = ({
  number,
  option,
  recommended,
  ...radio
}: OptionRowProps) => (
  <label className={ROW}>
    <Radio {...radio} />
    <span aria-hidden="true" className={BADGE}>
      {number}
    </span>
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-x-2 text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]">
        {option.label}
        {recommended ? (
          <span className="rounded-full border border-[oklch(var(--shell-composer-border))] px-2 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]">
            Recommended
          </span>
        ) : null}
      </span>
      {option.hint === undefined ? null : (
        <span className="block text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]">
          {option.hint}
        </span>
      )}
    </span>
  </label>
);

export type FreeRowProps = RadioProps & {
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly number: number;
  /** What typing in the field picks; the row's own pick by default. */
  readonly onFocus?: () => void;
  readonly onType: (value: string) => void;
  readonly value: string;
};

/** The last row: the person's own words, picked as soon as they type. */
export const FreeRow = ({
  inputRef,
  number,
  onFocus,
  onSelect,
  onType,
  value,
  ...radio
}: FreeRowProps) => (
  <label className={ROW}>
    <Radio {...radio} label="Something else" onSelect={onSelect} />
    <span aria-hidden="true" className={BADGE}>
      {number}
    </span>
    <input
      aria-label="Your own answer"
      className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))] outline-none placeholder:text-[oklch(var(--shell-text-placeholder))]"
      onChange={(event) => {
        onType(event.target.value);
      }}
      onFocus={onFocus ?? onSelect}
      placeholder="Something else…"
      ref={inputRef}
      type="text"
      value={value}
    />
  </label>
);

/** The card's heading: that the Session waits, and what it asks. */
export const QuestionHead = ({
  question,
  title = "Waiting for your answer",
}: {
  readonly question: string;
  readonly title?: string;
}) => (
  <p className="m-0 flex items-start gap-x-2.5 px-3 pb-1 pt-2 text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)]">
    <MessageCircleQuestion
      aria-hidden="true"
      className="mt-0.5 h-4 w-4 shrink-0 text-[oklch(var(--status-needs-you))]"
      strokeWidth={1.5}
    />
    <span className="min-w-0">
      <span className="block font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
        {title}
      </span>
      <span className="block break-words text-[oklch(var(--shell-text-secondary))]">
        {question}
      </span>
    </span>
  </p>
);

/**
 * The key hint and the button that sends the answer once there is one. The
 * hint keeps a readable width: in a card narrower than the two side by side
 * (about 360 px), the button wraps under it instead of squeezing the hint.
 */
export const CardFoot = ({
  hint = "Press a number to choose, Enter to send",
  ready,
  send = "Send answer",
}: {
  readonly hint?: string;
  readonly ready: boolean;
  readonly send?: string;
}) => (
  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 pb-1 pt-2">
    <span className="min-w-[14rem] flex-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]">
      {hint}
    </span>
    <button
      className="ml-auto inline-flex h-8 shrink-0 items-center rounded-full bg-[oklch(var(--shell-text-primary))] px-4 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-composer-bg))] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] disabled:opacity-50"
      disabled={!ready}
      type="submit"
    >
      {send}
    </button>
  </div>
);
