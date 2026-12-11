"use client";

import { useMemo, useRef, useState } from "react";

import type { GoalShowResult } from "@maiaos/protocol";
import { SESSION_GOAL_TARGET_TYPE } from "@maiaos/protocol";
import { Effect } from "effect";

import { followChanges } from "../connection";
import { type CommandState, useCommand, useFollowed } from "../host";
import {
  GoalChipFace,
  type GoalDraft,
  GoalSheet,
} from "../preview-shell/conversation";

import { readGoal } from "./commands";
import { draftOf, EMPTY_GOAL } from "./draft";
import { saveOf } from "./section";

/** The goal reads again at each change of a Session's goal, from this window, the CLI or another one. */
const GOAL_PACE = followChanges(
  { types: [SESSION_GOAL_TARGET_TYPE] },
  "30 seconds",
);

/** The Node's refusal of the last save, or the words for why Save sent none. */
const problemOf = (
  state: CommandState<unknown>,
  problem?: string,
): { readonly problem?: string } => {
  if (state.status === "failed") return { problem: state.text };
  return problem === undefined ? {} : { problem };
};

/** What the sheet edits: the goal as the Node held it when it opened, and the text typed since. */
type Editing = { readonly opened: GoalShowResult; readonly text: string };

/**
 * The save of a new goal text: `goal.set` when the sheet opened on no goal,
 * or `goal.update` at the revision it opened on, keeping the lines.
 */
export const textSaveOf = (sessionId: string, sheet: Editing) =>
  saveOf(sessionId, sheet.opened, {
    ...(sheet.opened.goal === null ? EMPTY_GOAL : draftOf(sheet.opened.goal)),
    text: sheet.text,
  });

/** The goal as it stands, when it moved since the sheet opened; nothing while it did not. */
export const movedOf = (
  editing: Editing | undefined,
  goal: GoalShowResult["goal"],
): string | undefined =>
  editing === undefined || editing.opened.goal?.revision === goal?.revision
    ? undefined
    : (goal?.text ?? "No goal.");

type GoalChipProps = {
  readonly draft?: GoalDraft;
  readonly sessionId: string;
};

/**
 * Takes each new `/goal` draft once: its text, or `current` when it typed
 * none, while no save runs; nothing for a draft already taken. It sets
 * state as the chip renders, so the sheet opens in that same render.
 */
const useDraftTaker = (draft?: GoalDraft) => {
  const [taken, setTaken] = useState(draft);
  return (busy: boolean, current = ""): string | undefined => {
    if (draft === undefined || draft === taken || busy) return undefined;
    setTaken(draft);
    return draft.text === "" ? current : draft.text;
  };
};

/**
 * The Session's goal as the first chip over the composer: one line,
 * truncated, or a quiet "Set goal". It opens the sheet that edits the full
 * text. Save sends `goal.update` at the revision the sheet opened on, or
 * `goal.set` when there was none; the Node keeps the definition-of-done
 * lines and mirrors the change into the harness's own goal. A refusal
 * shows the Node's words and the goal as it stands. A `/goal` in the chat
 * (`draft`) opens the sheet once with its text, or with the current goal
 * when it typed none.
 */
export const GoalChip = ({ draft, sessionId }: GoalChipProps) => {
  const program = useMemo(() => readGoal(sessionId), [sessionId]);
  const { refresh, state } = useFollowed(program, "offline", GOAL_PACE);
  const command = useCommand<unknown>();
  const [editing, setEditing] = useState<Editing>();
  const [problem, setProblem] = useState<string>();
  const takeDraft = useDraftTaker(draft);
  const chip = useRef<HTMLButtonElement>(null);
  if (state.status !== "ready") return null;
  const shown = state.value;
  const { goal } = shown;
  const fresh = takeDraft(command.state.status === "running", goal?.text);
  if (fresh !== undefined) setProblem(undefined);
  if (fresh !== undefined) setEditing({ opened: shown, text: fresh });
  const open = (text: string) => {
    command.reset();
    setProblem(undefined);
    setEditing({ opened: shown, text });
  };
  const close = () => {
    command.reset();
    setProblem(undefined);
    setEditing(undefined);
    chip.current?.focus({ preventScroll: true });
  };
  const save = (sheet: Editing) => {
    const plan = textSaveOf(sessionId, sheet);
    setProblem(plan.problem);
    if (plan.program !== undefined)
      command.run(
        plan.program.pipe(Effect.ensuring(Effect.sync(refresh))),
        close,
      );
    else if (plan.problem === undefined) close();
  };
  const moved = movedOf(editing, goal);
  return (
    <>
      {editing === undefined ? null : (
        <GoalSheet
          busy={command.state.status === "running"}
          {...(moved === undefined ? {} : { moved })}
          onCancel={close}
          onChange={(text) => {
            setEditing({ ...editing, text });
          }}
          onRebase={() => {
            open(goal?.text ?? "");
          }}
          onSave={() => {
            save(editing);
          }}
          {...problemOf(command.state, problem)}
          text={editing.text}
          title={goal === null ? "Set the goal" : "Edit the goal"}
        />
      )}
      <GoalChipFace
        expanded={editing !== undefined}
        goal={goal}
        onPress={() => {
          if (command.state.status === "running") return;
          if (editing === undefined) open(goal?.text ?? "");
          else close();
        }}
        ref={chip}
      />
    </>
  );
};
