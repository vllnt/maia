import type {
  GoalClearResult,
  GoalMarkResult,
  GoalSetResult,
  GoalShowResult,
  GoalTransitionResult,
  GoalUpdateResult,
  SessionGoal,
} from "@maiaos/sdk";

import { block, fields, tab } from "../../command-line/emit/index.js";

export type GoalResult =
  | GoalClearResult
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

/** One definition-of-done line: its number, a box, its text and, once done, its evidence and who marked it. */
const formatLine = ({ done, line, text }: SessionGoal["dod"][number]) =>
  `${block(`${String(line)}. [${done === null ? " " : "x"}] ${text}${done === null ? "" : ` (${done.evidence}, ${done.by})`}`)}\n`;

/**
 * A goal as a person reads it: its record, its text, then its definition of
 * done. Control characters give way to a replacement mark so the text never
 * moves the cursor or writes a line of its own.
 */
const formatGoal = (goal: SessionGoal): string =>
  `${fields([
    ["Revision", goal.revision],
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

export const formatGoalResult = ({ result }: CliGoalResult): string => {
  switch (result.method) {
    case "goal.clear":
      return `${tab([result.sessionId, "cleared", `revision ${result.revision}`, result.receipt.receiptId, result.delivery])}\n`;
    case "goal.mark":
    case "goal.set":
    case "goal.transition":
    case "goal.update":
      return `${tab([result.goal.sessionId, `revision ${result.goal.revision}`, result.goal.state, result.goal.digest, result.receipt.receiptId, result.delivery])}\n`;
    case "goal.show":
      return result.goal === null ? "No goal.\n" : formatGoal(result.goal);
  }
};
