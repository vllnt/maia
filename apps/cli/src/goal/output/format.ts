import type {
  GoalClearResult,
  GoalSetResult,
  GoalShowResult,
  GoalUpdateResult,
  SessionGoal,
} from "@maiaos/sdk";

import { block, fields, tab } from "../../command-line/emit/index.js";

export type GoalResult =
  GoalClearResult | GoalSetResult | GoalShowResult | GoalUpdateResult;

/** JSON output is the lossless SDK result; text is one line per change, and the goal's own text for a read. */
export type CliGoalResult = {
  readonly command: GoalResult["method"];
  readonly result: GoalResult;
};

const withEndingLine = (text: string): string =>
  text.endsWith("\n") ? text : `${text}\n`;

/**
 * A goal as a person reads it: its record, then its text, whose control
 * characters give way to a replacement mark so it never moves the cursor or
 * writes a line of its own.
 */
const formatGoal = ({ digest, revision, setAt, text }: SessionGoal): string =>
  `${fields([
    ["Revision", revision],
    ["Digest", digest],
    ["Set", setAt],
  ])}\n${withEndingLine(block(text))}`;

export const formatGoalResult = ({ result }: CliGoalResult): string => {
  switch (result.method) {
    case "goal.clear":
      return `${tab([result.sessionId, "cleared", `revision ${result.revision}`, result.receipt.receiptId, result.delivery])}\n`;
    case "goal.set":
    case "goal.update":
      return `${tab([result.goal.sessionId, `revision ${result.goal.revision}`, result.goal.digest, result.receipt.receiptId, result.delivery])}\n`;
    case "goal.show":
      return result.goal === null ? "No goal.\n" : formatGoal(result.goal);
  }
};
