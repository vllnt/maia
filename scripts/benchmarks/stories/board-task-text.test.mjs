import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../lib/process.mjs";

/**
 * The board-task-text verifier on what published canaries did and
 * answered, recorded once: `after`, a canary with the fix, which must
 * pass, and `before`, the canary before it, which must fail. Each case
 * changes one recorded value or one of the Node's answers, and must fail
 * the verifier for its own reason.
 *
 * @typedef {{ code?: unknown; error?: unknown; status?: unknown }} Answer
 * @typedef {{ create?: Answer; node: Answer; plan: Answer; titled?: unknown; update?: Answer }} Refused
 * @typedef {{ blank: { task?: unknown }; checklist: { task?: unknown }; refused: Refused; workspace?: unknown }} Run
 * @typedef {{ text?: unknown }} Line
 * @typedef {{ dod?: Line[]; text?: unknown }} Goal
 * @typedef {{ executor?: unknown; goal: Goal; taskId?: unknown }} Preview
 * @typedef {{ revision?: unknown; state?: unknown; text?: unknown; title?: unknown }} Task
 * @typedef {{ items: Array<{ id?: unknown; state?: unknown }>; nextCursor?: unknown }} Listed
 * @typedef {{ body: { ok?: boolean; result: { result: unknown } }; status?: number }} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ record: Run; world: World }} Recording
 * @typedef {Readonly<{ change?: (recording: Recording) => void; from?: "after" | "before"; record?: boolean }>} Change one case's change to the recording
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/board-task-text.mjs");
const fake = join(here, "../../fixtures/bench-stories/fakes/fake-maia.sh");
/** @type {{ after: Recording; before: Recording }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/sessions/board-task-text.json"),
    "utf8",
  ),
);
const scratch = mkdtempSync(join(tmpdir(), "maia-board-task-text-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});

/** Characters a cleaned line must drop, or keep, by code point. */
const OVERRIDE = String.fromCodePoint(8238);
const JOINER = String.fromCodePoint(8205);
const LINE_SEPARATOR = String.fromCodePoint(8232);

/** The replies folder the fake CLI reads. @param {string} folder @param {World} world */
const repliesIn = (folder, world) => {
  const replies = join(folder, "replies");
  mkdirSync(replies);
  world.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  return replies;
};

/**
 * The verifier's exit status and reason on a recording, changed first by
 * `change`; without `record` the run has no record.
 * @param {Change} [change]
 */
const verdict = ({ change, from = "after", record = true } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  /** @type {Recording} */
  const recording = JSON.parse(JSON.stringify(recorded[from]));
  change?.(recording);
  const expected = join(folder, "run.json");
  writeFileSync(expected, JSON.stringify(recording.record));
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: folder,
    environment: {
      ["FAKE_MAIA_REPLIES"]: repliesIn(folder, recording.world),
      ["MAIA_BENCH_CLI"]: cli,
      ...(record ? { ["MAIA_BENCH_EXPECTED"]: expected } : {}),
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/** The reply to the call whose arguments start with `prefix`. @param {World} world @param {string} prefix @returns {Reply} */
const replyTo = (world, prefix) => {
  const found = world.find(([key]) => key.startsWith(prefix));
  assert.ok(found, `the recording holds no reply to ${prefix}`);
  return found[1];
};

/** The Node's answer to `board tasks show` of the `which` task. @param {Recording} recording @param {"checklist" | "titled"} which @returns {Task} */
const shownTask = ({ record, world }, which) => {
  const id = which === "titled" ? record.refused.titled : record.checklist.task;
  const reply = replyTo(world, `board tasks show ${String(id)}`);
  return /** @type {{ task: Task }} */ (reply.body.result.result).task;
};

/** The Node's preview of the `which` task's delegation. @param {Recording} recording @param {"blank" | "checklist"} which @returns {Preview} */
const previewOf = ({ record, world }, which) =>
  /** @type {Preview} */ (
    replyTo(world, `board tasks delegate ${String(record[which].task)}`).body
      .result.result
  );

/** The checklist's definition of done. @param {Recording} recording @returns {Line[]} */
const checklistDone = (recording) =>
  previewOf(recording, "checklist").goal.dod ?? [];

/** The Workspace's task list. @param {Recording} recording @returns {Listed} */
const listedIn = ({ world }) =>
  /** @type {Listed} */ (replyTo(world, "board tasks list").body.result.result);

/** Sets the checklist's `index`th line to `text`. @param {number} index @param {string} text */
const doneLine = (index, text) => (/** @type {Recording} */ recording) => {
  const line = checklistDone(recording)[index];
  if (line !== undefined) line.text = text;
};

/** Sets a CLI refusal of `command`. @param {"create" | "plan" | "update"} command @param {Answer} answer */
const refusedAs =
  (command, answer) =>
  (/** @type {Recording} */ { record }) => {
    record.refused[command] = answer;
  };

/** Sets what the Node answered the create past the CLI. @param {Answer} answer */
const nodeAnswered =
  (answer) =>
  (/** @type {Recording} */ { record }) => {
    record.refused.node = answer;
  };

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const REFUSAL_MISTAKES = [
  [
    "the canary before the fix",
    { from: "before" },
    /board tasks create with a text of whitespace alone exited 0 with "no error", not 64 with invalid_argument or 70 with frame_invalid/u,
  ],
  [
    "a CLI refusal with another exit code",
    { change: refusedAs("create", { code: 1, error: "invalid_argument" }) },
    /board tasks create .* exited 1 with "invalid_argument"/u,
  ],
  [
    "a CLI refusal with the Node's exit code and the CLI's error",
    { change: refusedAs("update", { code: 70, error: "invalid_argument" }) },
    /board tasks update .* exited 70 with "invalid_argument"/u,
  ],
  [
    "a plan refused for another reason",
    { change: refusedAs("plan", { code: 64, error: "board_plan_invalid" }) },
    /board tasks plan .* exited 64 with "board_plan_invalid"/u,
  ],
  [
    "a run that recorded no update",
    {
      change: ({ record }) => {
        Reflect.deleteProperty(record.refused, "update");
      },
    },
    /board tasks update .* exited nothing with "no error"/u,
  ],
  [
    "a create past the CLI that the Node took",
    { change: nodeAnswered({ status: 200 }) },
    /the Node answered a create .* past the CLI with 200 and "no error", not 400 with frame_invalid/u,
  ],
  [
    "a create past the CLI refused for another reason",
    { change: nodeAnswered({ code: "board_state_conflict", status: 400 }) },
    /past the CLI with 400 and "board_state_conflict"/u,
  ],
  [
    "a create past the CLI refused with another status",
    { change: nodeAnswered({ code: "frame_invalid", status: 422 }) },
    /past the CLI with 422 and "frame_invalid"/u,
  ],
  [
    "a run that recorded no checklist task",
    {
      change: ({ record }) => {
        Reflect.deleteProperty(record.checklist, "task");
      },
    },
    /the run names no three tasks/u,
  ],
  [
    "a run that recorded an empty task ID",
    {
      change: ({ record }) => {
        record.blank.task = "";
      },
    },
    /the run names no three tasks/u,
  ],
  [
    "a run that names one task twice",
    {
      change: ({ record }) => {
        record.blank.task = record.checklist.task;
      },
    },
    /the run names no three tasks/u,
  ],
];

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const TASK_MISTAKES = [
  [
    "a titled task that took the blank text",
    {
      change: (recording) => {
        shownTask(recording, "titled").title = "untitled";
      },
    },
    /the titled task reads "untitled", "ready" at revision "1"/u,
  ],
  [
    "a titled task at a later revision",
    {
      change: (recording) => {
        shownTask(recording, "titled").revision = "2";
      },
    },
    /the titled task reads .*, "ready" at revision "2"/u,
  ],
  [
    "a titled task no longer ready",
    {
      change: (recording) => {
        shownTask(recording, "titled").state = "claimed";
      },
    },
    /the titled task reads .*, "claimed" at revision "1"/u,
  ],
  [
    "a dry run of the blank task the Node refused",
    {
      change: ({ record, world }) => {
        replyTo(
          world,
          `board tasks delegate ${String(record.blank.task)}`,
        ).status = 70;
      },
    },
    /maia board tasks delegate thread_\w+ .* did not answer/u,
  ],
  [
    "a preview of another task",
    {
      change: (recording) => {
        previewOf(recording, "blank").taskId = recording.record.checklist.task;
      },
    },
    /the dry run of the blank task previewed "task_\w+" on "codex-cli", not thread_\w+/u,
  ],
  [
    "a preview on another harness",
    {
      change: (recording) => {
        previewOf(recording, "checklist").executor = "claude-code";
      },
    },
    /the dry run of the checklist task previewed .* on "claude-code"/u,
  ],
  [
    "a blank task's goal of its own blank text",
    {
      change: (recording) => {
        previewOf(recording, "blank").goal.text = "   ";
      },
    },
    /the blank task's goal reads " {3}", not "Work on board task thread_\w+\."/u,
  ],
  [
    "a blank task's goal that names another task",
    {
      change: (recording) => {
        previewOf(recording, "blank").goal.text =
          `Work on board task ${String(recording.record.checklist.task)}.`;
      },
    },
    /the blank task's goal reads "Work on board task task_\w+\.", not/u,
  ],
  [
    "a blank task with no definition of done",
    {
      change: (recording) => {
        previewOf(recording, "blank").goal.dod = [];
      },
    },
    /the blank task's definition of done is \[\], not/u,
  ],
  [
    "a checklist task's goal that is not its text",
    {
      change: (recording) => {
        previewOf(recording, "checklist").goal.text =
          "Clean the checklist lines.";
      },
    },
    /the checklist task's goal reads "Clean the checklist lines\.", not its text/u,
  ],
  [
    "a checklist task whose text and goal text the Node left out",
    {
      change: (recording) => {
        Reflect.deleteProperty(shownTask(recording, "checklist"), "text");
        Reflect.deleteProperty(previewOf(recording, "checklist").goal, "text");
      },
    },
    /the checklist task's goal reads nothing, not its text nothing/u,
  ],
];

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const CHECKLIST_MISTAKES = [
  [
    "a checklist line that keeps the override",
    { change: doneLine(0, `Check the ${OVERRIDE}override line`) },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a checklist that keeps the zero-width space line as a blank one",
    {
      change: (recording) => {
        checklistDone(recording).splice(1, 0, { text: "" });
      },
    },
    /the checklist task's definition of done is \["Check the override line","","Close the CRLF line"/u,
  ],
  [
    "a checklist line that keeps its carriage return",
    { change: doneLine(1, "Close the CRLF line\r") },
    /the checklist task's definition of done is \["Check the override line","Close the CRLF line\\r"/u,
  ],
  [
    "a checklist line that dropped its joiner",
    {
      change: (recording) => {
        const line = checklistDone(recording)[2];
        if (line !== undefined)
          line.text = String(line.text).replace(JOINER, "");
      },
    },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a checklist line that keeps a line separator",
    {
      change: doneLine(
        3,
        `Drop the${LINE_SEPARATOR}line and theparagraph separators`,
      ),
    },
    /the checklist task's definition of done is .*, not/su,
  ],
  [
    "a long line cut one character past the bound",
    { change: doneLine(4, "é".repeat(513)) },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a long line cut short of the bound",
    { change: doneLine(4, "é".repeat(511)) },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a line that kept the character across the bound",
    {
      change: doneLine(
        5,
        `${"a".repeat(1022)}${String.fromCodePoint(128_512)}`,
      ),
    },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a line cut a character before the one across the bound",
    { change: doneLine(5, "a".repeat(1021)) },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a checklist that dropped its last line",
    {
      change: (recording) => {
        checklistDone(recording).pop();
      },
    },
    /the checklist task's definition of done is \["Check the override line",.*"é+"\], not/u,
  ],
];

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const WORKSPACE_MISTAKES = [
  [
    "a Workspace whose tasks run past one page",
    {
      change: (recording) => {
        listedIn(recording).nextCursor = "cursor_next";
      },
    },
    /the Workspace's tasks run past one page, to "cursor_next"/u,
  ],
  [
    "a Workspace that kept a blank task",
    {
      change: (recording) => {
        listedIn(recording).items.push({ id: "task_blank", state: "ready" });
      },
    },
    /the Workspace holds the tasks .*"task_blank ready".*, not the story's/u,
  ],
  [
    "a Workspace that lost the checklist task",
    {
      change: (recording) => {
        const listed = listedIn(recording);
        listed.items = listed.items.filter(
          ({ id }) => id !== recording.record.checklist.task,
        );
      },
    },
    /the Workspace holds the tasks .*, not the story's .*"task_\w+ ready"/u,
  ],
  [
    "a Workspace task no longer ready",
    {
      change: (recording) => {
        const [first] = listedIn(recording).items;
        if (first !== undefined) first.state = "claimed";
      },
    },
    /the Workspace holds the tasks .* claimed.*, not the story's/u,
  ],
  [
    "a run that recorded no Workspace",
    {
      change: ({ record }) => {
        Reflect.deleteProperty(record, "workspace");
      },
    },
    /the runner recorded no Workspace/u,
  ],
  [
    "a dry run that started a Session",
    {
      change: ({ world }) => {
        const listed = /** @type {Listed} */ (
          replyTo(world, "session list").body.result.result
        );
        listed.items.push({ id: "session_started" });
      },
    },
    /the Node holds 1 Sessions, not 0/u,
  ],
];

void test("passes on what the canary with the fix did", () => {
  assert.deepEqual(verdict(), { reason: "", status: 0 });
});

void test("passes when the Node, not the CLI, refused a blank text", () => {
  assert.deepEqual(
    verdict({
      change: refusedAs("create", { code: 70, error: "frame_invalid" }),
    }),
    { reason: "", status: 0 },
  );
});

[
  ...REFUSAL_MISTAKES,
  ...TASK_MISTAKES,
  ...CHECKLIST_MISTAKES,
  ...WORKSPACE_MISTAKES,
].forEach(([name, change, reason]) => {
  void test(`fails on ${name}`, () => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, said);
    assert.match(said, reason);
  });
});

void test("cannot judge a run with no record", () => {
  assert.equal(verdict({ record: false }).status, 3);
});
