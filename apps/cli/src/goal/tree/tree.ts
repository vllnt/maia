const goal = () => import("../index.js");

/** A Session's goal: the text, numbered definition of done and budget a person or the Session's parent sets for one Session, which its executor works toward. */
export const GOAL_TREE = {
  groups: [["goal", "A Session's goal."]],
  leaves: [
    [
      "goal set <session-id> [--file <path>] [--dod <line>...] [--check <command>...] [--budget-turns <n>] [--command-id <id>]",
      1,
      "goal.set",
      "Set a Session's goal, its definition of done and its budget.",
      { route: "<session-id>", run: [goal, "runGoalSet"] },
    ],
    [
      "goal show <session-id> [--history <n>]",
      1,
      "goal.show",
      "Show a Session's goal.",
      { route: "<session-id>", run: [goal, "runGoalShow"] },
    ],
    [
      "goal list --project <project-id> [--state <state>] [--limit <1..50>]",
      1,
      "goal.list",
      "List the goals of a Project's Sessions.",
      { route: "--project", run: [goal, "runGoalList"] },
    ],
    [
      "goal update <session-id> [--file <path>] [--dod <line>...] [--check <command>...] [--expected-revision <revision>] [--command-id <id>]",
      1,
      "goal.update",
      "Update a Session's goal.",
      { route: "<session-id>", run: [goal, "runGoalUpdate"] },
    ],
    [
      "goal mark <session-id> <line> --evidence <reference> [--expected-revision <revision>] [--command-id <id>]",
      1,
      "goal.mark",
      "Mark a definition-of-done line done, with its evidence.",
      { route: "<session-id>", run: [goal, "runGoalMark"] },
    ],
    [
      "goal transition <session-id> <state> [--expected-revision <revision>] [--command-id <id>]",
      1,
      "goal.transition",
      "Pause, block, resume, finish, fail or cancel a Session's goal.",
      { route: "<session-id>", run: [goal, "runGoalTransition"] },
    ],
    [
      "goal clear <session-id> [--expected-revision <revision>] [--command-id <id>]",
      1,
      "goal.clear",
      "Clear a Session's goal.",
      { route: "<session-id>", run: [goal, "runGoalClear"] },
    ],
  ],
} as const;
