"use client";

import { useMemo, useRef, useState } from "react";

import type { GoalShowResult } from "@maiaos/protocol";
import { SESSION_GOAL_TARGET_TYPE } from "@maiaos/protocol";

import { followChanges } from "../connection";
import { type CommandState, useCommand, useFollowed } from "../host";
import { GoalChipFace, GoalSheet } from "../preview-shell/conversation";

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
 * The Session's goal as the first chip over the composer: one line,
 * truncated, or a quiet "Set goal". It opens the sheet that edits the full
 * text. Save sends `goal.update` at the revision the sheet opened on, or
 * `goal.set` when there was none; the Node keeps the definition-of-done
 * lines and mirrors the change into the harness's own goal. A refusal
 * shows the Node's words and the goal as it stands.
 */
export const GoalChip = ({ sessionId }: { readonly sessionId: string }) => {
  const program = useMemo(() => readGoal(sessionId), [sessionId]);
  const { state } = useFollowed(program, "offline", GOAL_PACE);
  const command = useCommand<unknown>();
  const [editing, setEditing] = useState<Editing>();
  const [problem, setProblem] = useState<string>();
  const chip = useRef<HTMLButtonElement>(null);
  if (state.status !== "ready") return null;
  const shown = state.value;
  const { goal } = shown;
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
    const draft =
      sheet.opened.goal === null
        ? { ...EMPTY_GOAL, text: sheet.text }
        : { ...draftOf(sheet.opened.goal), text: sheet.text };
    const plan = saveOf(sessionId, sheet.opened, draft);
    setProblem(plan.problem);
    if (plan.program !== undefined) command.run(plan.program, close);
    else if (plan.problem === undefined) close();
  };
  const moved =
    editing === undefined || editing.opened.goal?.revision === goal?.revision
      ? undefined
      : (goal?.text ?? "No goal.");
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
          if (editing === undefined) open(goal?.text ?? "");
          else close();
        }}
        ref={chip}
      />
    </>
  );
};
