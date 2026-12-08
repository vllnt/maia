const trigger = () => import("../index.js");

/** Session triggers: a Session waits on another Session's turns and questions, a pull request's events, or the Node's clock. */
export const TRIGGER_TREE = {
  groups: [["trigger", "A Session's triggers."]],
  leaves: [
    [
      "trigger create <session-id> --source <session|time|pull_request> [--target <session-id>] [--link <link-id>] [--topic <topic>...] [--until <merged>] [--at <timestamp>] [--every <duration>] [--max-fires <1..100>] [--repeat] [--delivery <steer|queue>] [--expires <duration>] [--note <text>] [--command-id <id>]",
      1,
      "trigger.create",
      "Arm a trigger that wakes a Session.",
      {
        example:
          "maia trigger create <session-id> --source session --target <session-id> --topic turn.settled",
        route: "<session-id>",
        run: [trigger, "runTriggerCreate"],
      },
    ],
    [
      "trigger list [--session <session-id> | --project <project-id>] [--state <state>] [--limit <1..200>]",
      1,
      "trigger.list",
      "List triggers, newest first.",
      { run: [trigger, "runTriggerList"] },
    ],
    [
      "trigger show <trigger-id>",
      1,
      "trigger.show",
      "Show a trigger and its latest fires.",
      { run: [trigger, "runTriggerShow"] },
    ],
    [
      "trigger cancel <trigger-id>... [--command-id <id>]",
      1,
      "trigger.cancel",
      "Cancel triggers of one Session by their exact IDs.",
      { run: [trigger, "runTriggerCancel"] },
    ],
  ],
} as const;
