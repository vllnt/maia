"use client";

import { cn } from "@vllnt/ui";

import {
  ActionButton,
  Block,
  Field,
  FieldList,
  ItemList,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  shortId,
} from "../settings";
import { TONE_TEXT } from "../settings";

import { type HeldText, kib, type Read } from "./levels";
import type { FlowControls } from "./model";
import { FlowRow } from "./parts";

type Entry = { readonly id: string; readonly name: string };

export type AgentEditor = {
  readonly agents: Read<readonly Entry[]>;
  /** The selected Agent's instruction as the Node holds it. */
  readonly current?: HeldText;
  /** The text in the field: the Node's, or the person's edit. */
  readonly draft: string;
  readonly draftBytes: number;
  readonly limitBytes: number;
  readonly onAgent: (agentId: string) => void;
  readonly onDraft: (text: string) => void;
  readonly onReset: () => void;
  readonly save: FlowControls;
  readonly selected?: string;
};

/** Why the change cannot go to the Node yet, or none when it can. */
export const blockedOf = (editor: AgentEditor): string | undefined => {
  if (editor.draftBytes > editor.limitBytes)
    return `At most ${kib(editor.limitBytes)} KiB.`;
  if (editor.draft.trim() === "")
    return "An Agent's instruction cannot be empty.";
  return editor.current !== undefined && editor.draft !== editor.current.text
    ? undefined
    : "Edit the text first.";
};

const FIELD =
  "min-h-48 w-full resize-y rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-canvas))] p-3 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))]";

/** The field, its size against the cap, and the way to drop an edit. */
const InstructionField = ({
  editor,
  over,
}: {
  readonly editor: AgentEditor;
  readonly over: boolean;
}) => {
  const handleReset = editor.onReset;
  const edited =
    editor.current !== undefined && editor.draft !== editor.current.text;
  return (
    <div className="border-t border-[oklch(var(--shell-divider))] px-4 py-3">
      <textarea
        aria-label="Agent instruction"
        className={cn(FIELD, ROW_TEXT, PRIMARY)}
        onChange={(event) => {
          editor.onDraft(event.target.value);
        }}
        spellCheck={false}
        value={editor.draft}
      />
      <div className="mt-1 flex items-center justify-between gap-x-3">
        <span
          className={cn(
            META_TEXT,
            "tabular-nums",
            over ? TONE_TEXT.broken : MUTED,
          )}
        >
          {kib(editor.draftBytes)}/{kib(editor.limitBytes)} KiB
        </span>
        {edited ? (
          <ActionButton onClick={handleReset}>Discard edit</ActionButton>
        ) : null}
      </div>
    </div>
  );
};

/**
 * The Agent level: the selected Agent's instruction, edited in place, then
 * previewed and confirmed through `agents.change`.
 */
export const AgentLevel = ({ editor }: { readonly editor: AgentEditor }) => {
  if (editor.agents.status === "failed")
    return (
      <Notice>The Node did not list the Agents: {editor.agents.text}</Notice>
    );
  if (
    editor.agents.status === "ready" &&
    (editor.agents.value ?? []).length === 0
  )
    return <Notice>This Project has no active Agent.</Notice>;
  if (editor.current === undefined)
    return (
      <Notice>
        {editor.agents.status === "loading"
          ? "Reading the Agents…"
          : "Pick an Agent."}
      </Notice>
    );
  const blocked = blockedOf(editor);
  return (
    <Block title="Agent instruction">
      <FieldList>
        <Field label="Revision">
          <span className="tabular-nums">
            {editor.current.revision} · {shortId(editor.current.digest)}
          </span>
        </Field>
      </FieldList>
      <InstructionField
        editor={editor}
        over={editor.draftBytes > editor.limitBytes}
      />
      <ItemList>
        <FlowRow
          controls={editor.save}
          detail="Preview the change, then confirm it. The Agent's next Session starts with it."
          {...(blocked === undefined ? {} : { disabled: blocked })}
          label="Preview change"
        />
      </ItemList>
    </Block>
  );
};
