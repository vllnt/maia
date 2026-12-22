"use client";

import { type KeyboardEvent, useState } from "react";

import {
  applyMention,
  flatTargetsOf,
  type MentionGroup,
  mentionMatches,
  type MentionQuery,
  mentionQueryOf,
  type MentionTarget,
} from "../../../mentions";
import type { MentionSource } from "../source";

import { mentionStepOf } from "./step";

export type MentionMenuInput = {
  /** Where the field's caret sits in the draft. */
  readonly caret: number;
  readonly draft: string;
  /** Moves the caret to the end of the mention that filled in. */
  readonly onCaret: (caret: number) => void;
  readonly onDraftChange: (value: string) => void;
  readonly source?: MentionSource;
};

type Fill = Pick<MentionMenuInput, "draft" | "onCaret" | "onDraftChange">;

const NO_GROUPS: readonly MentionGroup[] = [];

/** A value that holds for one draft: a new draft falls back to `fallback`. */
const useHeld = <TValue>(draft: string, fallback: TValue) => {
  const [held, setHeld] = useState({ draft: "", value: fallback });
  return [
    held.draft === draft ? held.value : fallback,
    (value: TValue) => {
      setHeld({ draft, value });
    },
  ] as const;
};

const groupsOf = (
  query: MentionQuery,
  source: MentionSource | undefined,
): readonly MentionGroup[] =>
  source === undefined
    ? NO_GROUPS
    : mentionMatches(query.query, source.candidates, {
        ...(source.projectId === undefined
          ? {}
          : { projectId: source.projectId }),
        trigger: query.trigger,
        viewer: source.viewer,
      });

/** The `@`, `#` or `~` at the caret, the results for it, and whether the person closed them. */
const useResults = (
  draft: string,
  caret: number,
  source: MentionSource | undefined,
) => {
  const [closed, setClosed] = useHeld(draft, false);
  const query =
    source === undefined
      ? undefined
      : mentionQueryOf(draft, Math.min(caret, draft.length));
  const open = query !== undefined && !closed;
  const groups = open ? groupsOf(query, source) : NO_GROUPS;
  return {
    close: () => {
      setClosed(true);
    },
    groups,
    open,
    query,
    targets: flatTargetsOf(groups),
  };
};

/** The results plus the highlighted row, which stays inside the list. */
const useRows = (
  draft: string,
  caret: number,
  source: MentionSource | undefined,
) => {
  const results = useResults(draft, caret, source);
  const [held, setRow] = useHeld(draft, 0);
  const row = Math.min(held, Math.max(results.targets.length - 1, 0));
  return { ...results, active: results.targets[row], row, setRow };
};

type Rows = ReturnType<typeof useRows>;

/** Fills the chosen target into the draft in place of the typed query. */
const fillOf =
  (query: MentionQuery | undefined, fill: Fill) => (target: MentionTarget) => {
    if (query === undefined) return;
    const next = applyMention(fill.draft, query, target);
    fill.onDraftChange(next.text);
    fill.onCaret(next.caret);
  };

/** Takes the keys the open menu owns and reports whether it did. */
const keyHandlerOf =
  (rows: Rows, pick: (target: MentionTarget) => void) =>
  (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const { isComposing } = event.nativeEvent;
    const { key, shiftKey } = event;
    const step = rows.open
      ? mentionStepOf(
          { isComposing, key, shiftKey },
          rows.targets.length,
          rows.row,
        )
      : undefined;
    if (step === undefined) return false;
    event.preventDefault();
    if (step.kind === "dismiss") rows.close();
    else if (step.kind === "move") rows.setRow(step.row);
    else if (rows.active !== undefined) pick(rows.active);
    return true;
  };

/**
 * The mention menu over the field. `onKey` takes the keys the menu owns and
 * reports whether it did, so the field keeps the rest; `pick` fills the
 * chosen mention into the draft.
 */
export const useMentionMenu = ({
  caret,
  draft,
  onCaret,
  onDraftChange,
  source,
}: MentionMenuInput) => {
  const rows = useRows(draft, caret, source);
  const pick = fillOf(rows.query, { draft, onCaret, onDraftChange });
  return {
    active: rows.active,
    groups: rows.groups,
    onKey: keyHandlerOf(rows, pick),
    open: rows.open,
    pick,
  };
};
