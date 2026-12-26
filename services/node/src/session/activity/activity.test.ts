import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { activityOf, type ActivityState } from "./activity.js";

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

const sourceFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "migrations" || entry.name === "testing"
        ? []
        : sourceFiles(path);
    }
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });

// This guard is a heuristic over source text. The behavioural tests in
// settle.test.ts are the proof that every writer settles.
/** The top-level declarations of a file, each with its name and text. */
const declarationsOf = (
  text: string,
): readonly { readonly body: string; readonly name: string }[] =>
  text
    .split(/^(?=(?:export )?(?:async )?(?:const|function) )/mu)
    .map((body) => ({
      body,
      name:
        /^(?:export )?(?:async )?(?:const|function) (\w+)/u.exec(body)?.[1] ??
        "",
    }));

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

type Declarations = ReturnType<typeof declarationsOf>;
type Declaration = Declarations[number];

/** The declarations a declaration calls by name. */
const calledBy = (
  declarations: Declarations,
  caller: string,
): readonly string[] => {
  if (caller === "") return [];
  const body = declarations
    .filter(({ name }) => name === caller)
    .map((declaration) => declaration.body)
    .join("\n");
  return declarations
    .filter(
      ({ name }) => name !== "" && name !== caller && body.includes(`${name}(`),
    )
    .map(({ name }) => name);
};

const reaches = (
  declarations: Declarations,
  search: {
    readonly from: readonly string[];
    readonly seen?: readonly string[];
    readonly targets: ReadonlySet<string>;
  },
): boolean => {
  const [name, ...rest] = search.from;
  const seen = search.seen ?? [];
  if (name === undefined) return false;
  if (search.targets.has(name)) return true;
  const from = seen.includes(name)
    ? rest
    : [...new Set([...rest, ...calledBy(declarations, name)])].filter(
        (callee) => callee !== name && !seen.includes(callee),
      );
  return reaches(declarations, {
    from,
    seen: [...seen, name],
    targets: search.targets,
  });
};

/**
 * A `helper:` exemption holds when every declaration of the helper in the
 * owning scope marks the Session, a runner (calls `mutateTurn(` and the helper)
 * exists, and a call path leads from the writer's entry (the writer if it
 * passes `mutateTurn:` inline, else a `mutateTurn` caller) to that runner.
 */
const helperServes = (
  declarations: Declarations,
  writer: Declaration,
  helper: string,
): boolean => {
  const helpers = declarations.filter(({ name }) => name === helper);
  const marks =
    helpers.length > 0 &&
    helpers.every(({ body }) => body.includes("markSessionActivity"));
  const isRunner = ({ body, name }: Declaration) =>
    name !== "" &&
    name !== helper &&
    body.includes(`${helper}(`) &&
    body.includes("mutateTurn(");
  const runners = new Set(
    declarations
      .filter(
        (item) =>
          isRunner(item) &&
          declarations.every((d) => d.name !== item.name || isRunner(d)),
      )
      .map(({ name }) => name),
  );
  const entries = writer.body.includes("mutateTurn:")
    ? [writer.name]
    : declarations
        .filter(
          ({ body, name }) =>
            name !== "" &&
            name !== writer.name &&
            body.includes("mutateTurn") &&
            body.includes(`${writer.name}(`),
        )
        .map(({ name }) => name);
  return marks && reaches(declarations, { from: entries, targets: runners });
};

/**
 * The writers in one file that neither mark the Session nor hold a valid
 * exemption. `helper:` exemptions resolve across the owning scope folder.
 */
const unmarkedIn = (
  path: string,
  text: string,
  siblings: readonly string[] = [],
): readonly string[] => {
  const declarations = declarationsOf(text);
  const unmarked = declarations.filter(
    ({ body }) => WRITES.test(body) && !body.includes("markSessionActivity"),
  );
  if (unmarked.length === 0) return [];
  const scope = [...declarations, ...siblings.flatMap(declarationsOf)];
  return unmarked
    .filter((writer) => {
      const reason = UNMARKED_WRITERS.get(`${path}#${writer.name}`);
      if (reason === undefined) return true;
      return (
        reason.startsWith("helper:") &&
        !helperServes(scope, writer, reason.slice("helper:".length))
      );
    })
    .map(({ name }) => `${path}#${name}`);
};

const lifecycleWriter = (callback: boolean, runnerCall: string) =>
  `export const interruptTurn = (db) => {\n  ${callback ? `${runnerCall}(db, { mutateTurn: () => {` : "{"}\n    db.prepare("UPDATE session_turns SET x = 1").run();\n  ${callback ? "} });" : "}"}\n};\n`;
const lifecycleCaller = (runnerCall: string, callback: boolean) =>
  `export const completeTurn = (db) => {\n  ${callback ? `${runnerCall}(db, { mutateTurn: () => {` : "{"}\n    updateCompletedTurn(db);\n  ${callback ? "} });" : "}"}\n};\n`;
const lifecycleHelper = (mark: string) =>
  `const updateSessionRevision = (db) => {\n  ${mark}\n};\n`;
const lifecycleRunner = (callsHelper: boolean) =>
  `const applyMutation = (db, input) => {\n  input.mutateTurn();\n  ${callsHelper ? "updateSessionRevision(db);" : ""}\n};\n`;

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
    const unmarked = files
      .filter(([path]) => !EXEMPT.has(path))
      .flatMap(([path, text]) => {
        const siblings = (byScope.get(dirname(path)) ?? [])
          .filter(([other]) => other !== path)
          .map(([, sibling]) => sibling);
        return unmarkedIn(path, text, siblings);
      });
    expect(unmarked).toEqual([]);
  });

  it("flags SQL split over several lines", () => {
    const text =
      "export const bad = (db) => {\n  db.prepare(`UPDATE\n    sessions\n    SET state = 1`).run();\n};\n";
    expect(unmarkedIn("x.ts", text)).toEqual(["x.ts#bad"]);
  });

  it("accepts a helper only when a runner calls it, it marks, and the writer reaches that runner", () => {
    const path = "session/turn/storage/lifecycle/lifecycle.ts";
    const flagged = [`${path}#interruptTurn`];
    expect(unmarkedIn(path, lifecycleText())).toEqual([]);
    expect(unmarkedIn(path, lifecycleText({ callback: false }))).toEqual(
      flagged,
    );
    expect(unmarkedIn(path, lifecycleText({ calls: false }))).toEqual(flagged);
    expect(unmarkedIn(path, lifecycleText({ mark: "" }))).toEqual(flagged);
    expect(unmarkedIn(path, lifecycleText({ runnerCall: "run" }))).toEqual(
      flagged,
    );
  });

  it("resolves a helper across sibling files in the owning scope and rejects broken cross-file links", () => {
    const path = "session/turn/storage/lifecycle/lifecycle.ts";
    const writer =
      'const updateCompletedTurn = (db) => {\n  db.prepare("UPDATE session_turns SET state = 1").run();\n};\n';
    const marked = lifecycleHelper("markSessionActivity(db);");
    const core = marked + lifecycleRunner(true);
    const entry = lifecycleCaller("applyMutation", true);
    const flagged = [`${path}#updateCompletedTurn`];
    expect(unmarkedIn(path, writer, [entry, core])).toEqual([]);
    [
      [],
      [lifecycleCaller("applyMutation", false), core],
      [lifecycleCaller("run", true), core],
      [entry, marked + lifecycleRunner(false)],
      [entry, core, lifecycleRunner(false)],
      [entry, core, lifecycleHelper("")],
    ].forEach((siblings) => {
      expect(unmarkedIn(path, writer, siblings)).toEqual(flagged);
    });
  });
});
