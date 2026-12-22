"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";

import { META_TEXT, PAD_X, ROW_TEXT } from "../../dock";
import { ActionButton } from "../../settings";

/** The Node's bounds on a page's title and purpose. */
const TITLE_LENGTH = 120;
const PURPOSE_LENGTH = 280;

const INPUT = cn(
  ROW_TEXT,
  "min-h-11 w-full rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-transparent px-2 outline-none focus-visible:border-[oklch(var(--shell-text-secondary))] md:min-h-8",
);

export type PageFormValues = {
  readonly purpose: string;
  readonly title: string;
};

/**
 * A page's title and its one-sentence purpose, for a new page or a rename.
 * It keeps what the person typed until they cancel, so a refused save loses
 * nothing; both fields are one line, and a page needs both.
 */
export const PageForm = ({
  busy,
  initial = { purpose: "", title: "" },
  label,
  onCancel,
  onSave,
  saveLabel,
}: {
  readonly busy: boolean;
  readonly initial?: PageFormValues;
  /** What the form does, as a screen reader names it: "New page", "Rename Release". */
  readonly label: string;
  readonly onCancel: () => void;
  readonly onSave: (values: PageFormValues) => void;
  readonly saveLabel: string;
}) => {
  const [values, setValues] = useState(initial);
  const title = values.title.trim();
  const purpose = values.purpose.trim();
  return (
    <form
      aria-label={label}
      className={cn(
        PAD_X,
        "space-y-2 border-b border-[oklch(var(--shell-divider))] py-3",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        if (title !== "" && purpose !== "") onSave({ purpose, title });
      }}
    >
      <label className={cn(META_TEXT, "block space-y-1")}>
        <span>Title</span>
        <input
          className={INPUT}
          maxLength={TITLE_LENGTH}
          name="title"
          onChange={(event) => {
            setValues({ ...values, title: event.target.value });
          }}
          value={values.title}
        />
      </label>
      <label className={cn(META_TEXT, "block space-y-1")}>
        <span>Purpose, in one sentence</span>
        <input
          className={INPUT}
          maxLength={PURPOSE_LENGTH}
          name="purpose"
          onChange={(event) => {
            setValues({ ...values, purpose: event.target.value });
          }}
          value={values.purpose}
        />
      </label>
      <div className="flex gap-x-2">
        <ActionButton
          disabled={busy || title === "" || purpose === ""}
          primary
          submit
        >
          {saveLabel}
        </ActionButton>
        <ActionButton onClick={onCancel}>Cancel</ActionButton>
      </div>
    </form>
  );
};
