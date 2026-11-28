/** Where a goal stands, by the board's column ids. */
export type GoalColumn =
  "backlog" | "cancelled" | "done" | "failed" | "in-progress";

/** The goal a Session works on, as the bar over its conversation shows it. */
export type SessionGoal = {
  readonly column: GoalColumn;
  readonly text: string;
};

/** The wording of a column; the goal rows use the same words. */
export const stateLabelOf = (column: GoalColumn): string => {
  switch (column) {
    case "backlog":
      return "Backlog";
    case "cancelled":
      return "Cancelled";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "in-progress":
      return "In progress";
  }
};

/** The text an edit saves, or none when the edit is empty or changes nothing. */
export const editedText = (
  current: string,
  typed: string,
): string | undefined => {
  const next = typed.trim();
  return next === "" || next === current.trim() ? undefined : next;
};
