import type {
  GoalClearResult,
  GoalListResult,
  GoalMarkResult,
  GoalSetResult,
  GoalShowResult,
  GoalTransitionResult,
  GoalUpdateResult,
  SessionGoal,
} from "@maiaos/sdk";

import {
  block,
  cell,
  fields,
  formatRows,
  tab,
} from "../../command-line/emit/index.js";

export type GoalResult =
  | GoalClearResult
  | GoalListResult
  | GoalMarkResult
  | GoalSetResult
  | GoalShowResult
  | GoalTransitionResult
  | GoalUpdateResult;

/** JSON output is the lossless SDK result; text is one line per change, and the goal's own text for a read. */
export type CliGoalResult = {
  readonly command: GoalResult["method"];
  readonly result: GoalResult;
};

const withEndingLine = (text: string): string =>
  text.endsWith("\n") ? text : `${text}\n`;

/** One definition-of-done line: its number, a box, its text, the command that checks it and, once done, its evidence and who marked it. */
const formatLine = ({ done, line, run, text }: SessionGoal["dod"][number]) =>
  `${block(`${String(line)}. [${done === null ? " " : "x"}] ${text}${run === undefined ? "" : ` Check: ${run}`}${done === null ? "" : ` (${done.evidence}, ${done.by})`}`)}\n`;

type GoalVersion = NonNullable<GoalShowResult["history"]>[number];

/** One version: its number, current or earlier, its time, its actor and its first line. */
const formatVersion = (current: number | undefined) => (version: GoalVersion) =>
  `${tab([
    `version ${String(version.version)}`,
    version.version === current ? "current" : "earlier",
    version.setAt,
    version.setBy ?? "-",
    block(version.text.split("\n")[0] ?? ""),
  ])}\n`;

/** The versions a read asked for, the newest first, after the goal. */
const formatHistory = (result: GoalShowResult): string =>
  result.history === undefined || result.history.length === 0
    ? ""
    : `\nHistory:\n${result.history.map(formatVersion(result.goal?.version)).join("")}`;

/**
 * A goal as a person reads it: its record, its text, then its definition of
 * done. Control characters give way to a replacement mark so the text never
 * moves the cursor or writes a line of its own.
 */
const formatGoal = (goal: SessionGoal): string =>
  `${fields([
    ["Revision", goal.revision],
    ["Version", String(goal.version)],
    ["State", goal.state],
    [
      "Budget",
      goal.budget === null
        ? undefined
        : `${String(goal.budget.used)}/${String(goal.budget.limit)} ${goal.budget.unit}`,
    ],
    ["Digest", goal.digest],
    ["Set", goal.setAt],
  ])}\n${withEndingLine(block(goal.text))}${goal.dod.map(formatLine).join("")}`;

/** One goal a list names: its Session, state, definition-of-done progress, budget and the start of its text. */
const formatList = ({ items }: GoalListResult): string =>
  formatRows(
    items,
    (goal) =>
      tab([
        goal.sessionId,
        goal.state,
        `${String(goal.dod.done)}/${String(goal.dod.total)}`,
        goal.budget === null
          ? "-"
          : `${String(goal.budget.used)}/${String(goal.budget.limit)} ${goal.budget.unit}`,
        cell(goal.text),
      ]),
    {
      empty: "No goals.",
      headers: ["SESSION", "STATE", "DONE", "BUDGET", "GOAL"],
    },
  );

export const formatGoalResult = ({ result }: CliGoalResult): string => {
  switch (result.method) {
    case "goal.list":
      return formatList(result);
    case "goal.clear":
      return `${tab([result.sessionId, "cleared", `revision ${result.revision}`, result.receipt.receiptId, result.delivery])}\n`;
    case "goal.mark":
    case "goal.set":
    case "goal.transition":
    case "goal.update":
      return `${tab([result.goal.sessionId, `revision ${result.goal.revision}`, result.goal.state, result.goal.digest, result.receipt.receiptId, result.delivery])}\n`;
    case "goal.show":
      return `${result.goal === null ? "No goal.\n" : formatGoal(result.goal)}${formatHistory(result)}`;
  }
};
