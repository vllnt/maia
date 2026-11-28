import type { TreeFragment } from "../../command-tree/index.js";

const routine = () => import("../index.js");

/** Scheduled Sessions: fired once, on an interval, at a weekday time or on an event, or run on demand, from a stored template. */
export const ROUTINE_TREE: TreeFragment = {
  groups: [
    ["routine", "Time- and event-scheduled Sessions on exact Projects."],
    ["routine trigger", "Signed webhook calls that fire a routine."],
  ],
  leaves: [
    [
      "routine create (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["routine.create.preview", "routine.create.confirm"],
      "Create a routine after a preview.",
      {
        example: "maia --json routine create --input-stdin --dry-run",
        kind: "two-phase",
        run: [routine, "runRoutineCreate"],
      },
    ],
    [
      "routine list [--project <project-id>] [--state <active|paused|disabled>] [--limit <1..100>] [--after <cursor>]",
      1,
      "routine.list",
      "List routines.",
      { route: "--project", run: [routine, "runRoutineList"] },
    ],
    [
      "routine show <routine-id>",
      1,
      "routine.show",
      "Show a routine and its latest fires.",
      { route: "<routine-id>", run: [routine, "runRoutineShow"] },
    ],
    [
      "routine runs [<routine-id>] [--limit <1..100>] [--after <cursor>]",
      1,
      "routine.runs",
      "List the fires of a routine, or of every routine on the Node.",
      { route: "<routine-id>", run: [routine, "runRoutineRuns"] },
    ],
    [
      "routine import <path>... --project <project-id> [--prompts <dir>] [--connection <connection-id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["routine.list", "routine.create.preview", "routine.create.confirm"],
      "Create routines from vllnt.routine/v1 files after a preview.",
      {
        example:
          "maia --json routine import routines --project <project-id> --dry-run",
        kind: "composite",
        route: "--project",
        run: [routine, "runRoutineImport"],
      },
    ],
    [
      "routine run <routine-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["routine.run.preview", "routine.run.confirm"],
      "Run a routine now, after a preview.",
      {
        example:
          "maia --json routine run <routine-id> --expected-revision 1 --dry-run",
        kind: "two-phase",
        route: "<routine-id>",
        run: [routine, "runRoutineRun"],
      },
    ],
    [
      "routine pause <routine-id> --expected-revision <revision> [--command-id <id>]",
      1,
      "routine.pause",
      "Pause a routine; it fires no Session until resumed.",
      { route: "<routine-id>", run: [routine, "runRoutinePause"] },
    ],
    [
      "routine resume <routine-id> --expected-revision <revision> [--command-id <id>]",
      1,
      "routine.resume",
      "Resume a paused routine from its next slot.",
      { route: "<routine-id>", run: [routine, "runRoutineResume"] },
    ],
    [
      "routine update <routine-id> --expected-revision <revision> [--prompt <text> | --prompt-file <path>] [--schedule <json>] [--agent <agent-id>] [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["routine.update.preview", "routine.update.confirm"],
      "Change a routine's prompt, schedule or Agent, after a preview.",
      {
        example:
          "maia --json routine update <routine-id> --expected-revision 1 --prompt 'List the open reviews.' --dry-run",
        kind: "two-phase",
        route: "<routine-id>",
        run: [routine, "runRoutineUpdate"],
      },
    ],
    [
      "routine move (<routine-id> --project <project-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --yes] | --confirm-stdin)",
      1,
      ["routine.move.preview", "routine.move.confirm"],
      "Move a routine to another Project of its container, after a preview.",
      {
        example:
          "maia --json routine move <routine-id> --project <project-id> --expected-revision 1 --dry-run",
        kind: "two-phase",
        route: "<routine-id>",
        run: [routine, "runRoutineMove"],
      },
    ],
    [
      "routine disable <routine-id> --expected-revision <revision> [--command-id <id>] [--dry-run | --confirm-stdin | --yes]",
      1,
      ["routine.disable.preview", "routine.disable.confirm"],
      "Disable a routine for good, after a preview.",
      {
        example:
          "maia --json routine disable <routine-id> --expected-revision 1 --dry-run",
        kind: "two-phase",
        route: "<routine-id>",
        run: [routine, "runRoutineDisable"],
      },
    ],
    [
      "routine trigger add (<routine-id> [--filter <path=value>...] [--rate-per-minute <1..60>] [--command-id <id>] (--dry-run | --yes --secret-stdin) | --confirm-stdin)",
      1,
      ["routine.trigger.create.preview", "routine.trigger.create.confirm"],
      "Add a signed webhook trigger to a routine, after a preview.",
      {
        example:
          "maia --json routine trigger add <routine-id> --filter action=opened --dry-run",
        kind: "two-phase",
        route: "<routine-id>",
        run: [routine, "runRoutineTriggerAdd"],
      },
    ],
    [
      "routine trigger list --routine <routine-id>",
      1,
      "routine.trigger.list",
      "List a routine's webhook triggers.",
      { route: "--routine", run: [routine, "runRoutineTriggerList"] },
    ],
    [
      "routine trigger disable <trigger-id> --expected-revision <revision> [--command-id <id>]",
      1,
      "routine.trigger.disable",
      "Disable a webhook trigger; it admits no more calls.",
      { run: [routine, "runRoutineTriggerDisable"] },
    ],
  ],
};
