import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { activityOf, type ActivityState } from "./activity.js";
import { sourceFiles, unmarkedIn } from "./testing/coverage-guard.js";

const STOPPED: readonly ActivityState[] = [
  "failed",
  "recovering",
  "starting",
  "stopped",
  "stopping",
];
const LIVE: readonly ActivityState[] = [
  "idle",
  "interrupted",
  "running",
  "waiting-approval",
];

describe("activityOf", () => {
  it.each(STOPPED)(
    "reports %s as stopped whatever else is pending",
    (state) => {
      expect(
        activityOf({
          frontApprovalId: "approval_1",
          hasActiveTurn: true,
          state,
        }),
      ).toEqual({ activity: "stopped" });
    },
  );

  it.each(LIVE)("reports an approval first in %s", (state) => {
    expect(
      activityOf({ frontApprovalId: "approval_1", hasActiveTurn: true, state }),
    ).toEqual({ activity: "waiting_approval", approvalId: "approval_1" });
  });

  it.each(LIVE)("reports working while any turn is active in %s", (state) => {
    expect(activityOf({ hasActiveTurn: true, state })).toEqual({
      activity: "working",
    });
  });

  it.each(LIVE)("reports idle with nothing active in %s", (state) => {
    expect(activityOf({ hasActiveTurn: false, state })).toEqual({
      activity: "idle",
    });
  });

  it("reports idle in waiting-approval when no live approval remains", () => {
    expect(
      activityOf({ hasActiveTurn: false, state: "waiting-approval" }),
    ).toEqual({ activity: "idle" });
  });
});

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** Writers of what decides activity that cannot change it. */
const EXEMPT = new Set(["session/storage/lifecycle/edit.ts"]);

const WRITES =
  /UPDATE\s+sessions\s+SET|INSERT\s+INTO\s+sessions\b|INSERT\s+INTO\s+session_turns|UPDATE\s+session_turns|INSERT\s+INTO\s+session_approvals|UPDATE\s+session_approvals/iu;

/**
 * Writers without their own mark. A `helper:` entry names a function in the
 * owning scope folder whose declarations all mark the Session in the same
 * transaction; any other entry names a column that cannot change activity.
 */
const UNMARKED_WRITERS = new Map<string, string>([
  ["session/activity/settle.ts#settleActivity", "the checkpoint column"],
  ["session/activity/settle.ts#settleStatus", "the checkpoint columns"],
  [
    "session/storage/executor/in-place/fence.ts#release",
    "the switch_fence column",
  ],
  [
    "session/storage/executor/switch.ts#fenceTx",
    "the stop_revision and switch_fence columns",
  ],
  [
    "session/storage/record/transition.ts#markSessionStopped",
    "the stop_revision and switch_fence columns",
  ],
  [
    "session/storage/tool-selection/tool-selection.ts#makeToolSelectionDatabaseOperations",
    "the in_flight_tool_selection_json column",
  ],
  [
    "session/storage/tool-selection/tool-selection.ts#snapshotTurnTools",
    "the in_flight_tool_selection_json column",
  ],
  [
    "session/storage/tool-selection/tool-selection.ts#writeToolChange",
    "the in_flight_tool_selection_json column",
  ],
  [
    "session/storage/worktree/command.ts#markSessionArchived",
    "the archived_at column",
  ],
  [
    "session/storage/worktree/command.ts#markSessionUnarchived",
    "the archived_at column",
  ],
  [
    "session/turn/storage/lifecycle/interrupt-command/turn-rows.ts#updateFailedTurnRow",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/interrupt-command/turn-rows.ts#updateInterruptedTurnRow",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/interrupt-command/turn-rows.ts#updateSteeredTurnRow",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#interruptTurn",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#recordTurnCompaction",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#requeueCutTurn",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#rewriteResumeText",
    "the resume_text column",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#setDispatching",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#setRunning",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#updateCompletedTurn",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/lifecycle.ts#updateFailedTurn",
    "helper:updateSessionRevision",
  ],
  [
    "session/turn/storage/lifecycle/queue-order.ts#moveTurnToQueueFront",
    "the sequence column",
  ],
  [
    "session/turn/storage/queue/changes/change.ts#reviseQueuedTurn",
    "the input_text and revision columns",
  ],
  [
    "session/turn/storage/queue/send/insert.ts#advanceSessionRevision",
    "the revision column",
  ],
  [
    "session/turn/storage/queue/send/insert.ts#titleFromFirstTurn",
    "the title column",
  ],
]);

const unmarked = (
  path: string,
  text: string,
  options: {
    readonly exemptions?: ReadonlyMap<string, string>;
    readonly siblings?: readonly (readonly [string, string])[];
  } = {},
) =>
  unmarkedIn(path, text, {
    exemptions: options.exemptions ?? UNMARKED_WRITERS,
    ...(options.siblings === undefined ? {} : { siblings: options.siblings }),
    writes: WRITES,
  });

const lifecycleWriter = (callback: boolean, runnerCall: string) =>
  `export const interruptTurn = (db) => {\n  ${callback ? `${runnerCall}(db, { mutateTurn: () => {` : "{"}\n    db.prepare("UPDATE session_turns SET x = 1").run();\n  ${callback ? "} });" : "}"}\n};\n`;
const lifecycleHelper = (mark: string, exported = false) =>
  `${exported ? "export " : ""}const updateSessionRevision = (db) => {\n  ${mark}\n};\n`;
const lifecycleRunner = (callsHelper: boolean, exported = false) =>
  `${exported ? "export " : ""}const applyMutation = (db, input) => {\n  input.mutateTurn();\n  ${callsHelper ? "updateSessionRevision(db);" : ""}\n};\n`;

const lifecycleText = (
  options: {
    readonly callback?: boolean;
    readonly calls?: boolean;
    readonly mark?: string;
    readonly runnerCall?: string;
  } = {},
) =>
  lifecycleHelper(options.mark ?? "markSessionActivity(db);") +
  lifecycleRunner(options.calls ?? true) +
  lifecycleWriter(
    options.callback ?? true,
    options.runnerCall ?? "applyMutation",
  );

describe("session activity coverage", () => {
  it("marks the Session inside every function that writes what decides its activity", () => {
    const files = sourceFiles(sourceRoot).map(
      (file) =>
        [relative(sourceRoot, file), readFileSync(file, "utf8")] as const,
    );
    const byScope = Map.groupBy(files, ([path]) => dirname(path));
    const violations = files
      .filter(([path]) => !EXEMPT.has(path))
      .flatMap(([path, text]) =>
        unmarked(path, text, {
          siblings: (byScope.get(dirname(path)) ?? []).filter(
            ([other]) => other !== path,
          ),
        }),
      );
    expect(violations).toEqual([]);
  });

  it("flags SQL split over several lines", () => {
    const text =
      "export const bad = (db) => {\n  db.prepare(`UPDATE\n    sessions\n    SET state = 1`).run();\n};\n";
    expect(unmarked("x.ts", text)).toEqual(["x.ts#bad"]);
  });

  it("accepts a helper only when a runner calls it, it marks, and the writer reaches that runner", () => {
    const path = "session/turn/storage/lifecycle/lifecycle.ts";
    const flagged = [`${path}#interruptTurn`];
    expect(unmarked(path, lifecycleText())).toEqual([]);
    [
      { callback: false },
      { calls: false },
      { mark: "" },
      { runnerCall: "run" },
    ].forEach((options) => {
      expect(unmarked(path, lifecycleText(options))).toEqual(flagged);
    });
    expect(
      unmarked(path, lifecycleText(), {
        exemptions: new Map([[`${path}#interruptTurn`, "helper:"]]),
      }),
    ).toEqual(flagged);
  });

  it("resolves exported sibling imports and rejects decoys, unexported or member calls", () => {
    const directory = "session/turn/storage/lifecycle";
    const path = `${directory}/lifecycle.ts`;
    const core =
      lifecycleHelper("markSessionActivity(db);", true) +
      lifecycleRunner(true, true);
    const writer =
      'export const updateCompletedTurn = (db) => {\n  db.prepare("UPDATE session_turns SET state = 1").run();\n};\n';
    const caller =
      'import { applyMutation } from "./core.js";\nimport { updateCompletedTurn } from "./lifecycle.js";\nexport const completeTurn = (db) => {\n  applyMutation(db, { mutateTurn: () => { updateCompletedTurn(db); } });\n};\n';
    const ok: readonly (readonly [string, string])[] = [
      [`${directory}/caller.ts`, caller],
      [`${directory}/core.ts`, core],
    ];
    expect(unmarked(path, writer, { siblings: ok })).toEqual([]);
    const brokenAppend =
      "const appendTurnEvent = (db, input) => { input.mutateTurn(); };\n" +
      lifecycleWriter(true, "appendTurnEvent");
    const cases: readonly (readonly [
      string,
      string,
      readonly (readonly [string, string])[],
    ])[] = [
      ["updateCompletedTurn", writer, []],
      ["updateCompletedTurn", writer.replace("export ", ""), ok],
      [
        "updateCompletedTurn",
        `${writer}const bad = (db) => { updateCompletedTurn(db); };\n`,
        ok,
      ],
      [
        "interruptTurn",
        brokenAppend,
        [
          [`${directory}/core.ts`, core],
          [
            `${directory}/decoy.ts`,
            'import { applyMutation } from "./core.js";\nconst appendTurnEvent = (db, input) => { applyMutation(db, input); };\n',
          ],
        ],
      ],
      [
        "interruptTurn",
        lifecycleWriter(true, "other"),
        [
          [`${directory}/core.ts`, core],
          [
            `${directory}/decoy.ts`,
            `import { applyMutation } from "./core.js";\n${lifecycleWriter(true, "applyMutation")}`,
          ],
        ],
      ],
      [
        "updateCompletedTurn",
        writer,
        [
          [`${directory}/caller.ts`, caller],
          [
            `${directory}/core.ts`,
            lifecycleHelper("markSessionActivity(db);", true) +
              lifecycleRunner(true, false),
          ],
        ],
      ],
      [
        "updateCompletedTurn",
        writer,
        [
          [
            `${directory}/caller.ts`,
            caller.replace("./core.js", "./sub/index.js"),
          ],
          [`${directory}/core.ts`, core],
        ],
      ],
      [
        "updateCompletedTurn",
        writer,
        [...ok, [`${directory}/decoy.ts`, lifecycleHelper("", true)]],
      ],
      [
        "interruptTurn",
        `import { run } from "./decoy.js";\n${lifecycleWriter(true, "other")}`,
        [
          [`${directory}/core.ts`, core],
          [
            `${directory}/decoy.ts`,
            'import { applyMutation } from "./core.js";\nexport const run = (db, input) => { applyMutation(db, input); };\n',
          ],
        ],
      ],
    ];
    cases.forEach(([name, source, siblings]) => {
      expect(unmarked(path, source, { siblings })).toEqual([`${path}#${name}`]);
    });
  });
});
