"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";

import type { ChangeLine } from "./model";
import { BUTTON, ERROR, FIELD, META, PRIMARY, Section } from "./parts";
import {
  bytesOf,
  changeLinesOf,
  instructionsErrorOf,
  MAX_PROJECT_INSTRUCTIONS_BYTES,
} from "./rules";

const LINE_TONES: Readonly<Record<ChangeLine["kind"], string>> = {
  added:
    "bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-primary))]",
  kept: "text-[oklch(var(--shell-text-muted))]",
  removed: "text-[oklch(var(--shell-text-secondary))] line-through",
};

const MARKS: Readonly<Record<ChangeLine["kind"], string>> = {
  added: "+",
  kept: " ",
  removed: "-",
};

/** The change as a person confirms it: removed lines, then added ones, with the kept lines around them. */
const ChangePreview = ({
  lines,
}: {
  readonly lines: readonly ChangeLine[];
}) => (
  <div
    aria-label="Change preview"
    className="max-h-56 overflow-auto rounded-[0.5rem] border border-[oklch(var(--shell-divider))] py-1 font-mono text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]"
    role="region"
  >
    {lines.map((line) => (
      <div
        className={cn("whitespace-pre-wrap px-2", LINE_TONES[line.kind])}
        key={line.id}
      >
        <span aria-hidden="true" className="mr-2 select-none">
          {MARKS[line.kind]}
        </span>
        {line.text === "" ? " " : line.text}
      </div>
    ))}
  </div>
);

/**
 * The Project's instructions: an editable text with its byte count against
 * the protocol limit. Editing shows the change; Save asks the Node for its
 * preview, and the Node's receipt says it saved.
 */
export const InstructionsSection = ({
  onSave,
  saved,
}: {
  readonly onSave: (instructions: string) => void;
  readonly saved: string;
}) => {
  const [draft, setDraft] = useState(saved);
  const error = instructionsErrorOf(draft);
  const dirty = draft !== saved;
  return (
    <Section id="project-instructions" title="Instructions">
      <p className={META}>Every Session in this Project reads these first.</p>
      <textarea
        aria-describedby="project-instructions-count"
        aria-invalid={error !== undefined}
        aria-label="Project instructions"
        className={cn(FIELD, "min-h-32 resize-y py-2")}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        placeholder="What every Session here should know: the product, the voice, what needs a person."
        value={draft}
      />
      <p
        className={cn(META, "tabular-nums", error !== undefined && ERROR)}
        id="project-instructions-count"
      >
        {error ??
          `${String(bytesOf(draft))} of ${String(MAX_PROJECT_INSTRUCTIONS_BYTES)} bytes`}
      </p>
      {dirty ? (
        <>
          <ChangePreview lines={changeLinesOf(saved, draft)} />
          <div className="flex justify-end gap-x-2">
            <button
              className={BUTTON}
              onClick={() => {
                setDraft(saved);
              }}
              type="button"
            >
              Discard
            </button>
            <button
              className={PRIMARY}
              disabled={error !== undefined}
              onClick={() => {
                onSave(draft);
              }}
              type="button"
            >
              Save…
            </button>
          </div>
        </>
      ) : null}
    </Section>
  );
};
