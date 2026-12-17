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
 * changes one recorded value, or the Workspace's task list, and must fail
 * the verifier for its own reason.
 *
 * @typedef {{ text?: unknown }} Line
 * @typedef {{ dod?: Line[]; text?: unknown }} Goal
 * @typedef {{ code?: unknown; error?: unknown; result?: Record<string, unknown> & { executor?: unknown; goal?: Goal; taskId?: unknown } }} Answer
 * @typedef {{ preview: Answer; task?: unknown }} Delegation
 * @typedef {{ blank: Delegation; checklist: Delegation; refused: { create: Answer; plan: Answer; titled?: unknown; update: Answer }; workspace?: unknown }} Run
 * @typedef {{ items: Array<{ id?: unknown }> }} Listed
 * @typedef {Array<[string, { body: { result: { result: Listed } }; status?: number }]>} World
 * @typedef {{ record: Run; world: World }} Recording
 * @typedef {Readonly<{ from?: "after" | "before"; record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change to the recording
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/board-task-text.mjs");
const fake = join(here, "../../fixtures/bench-stories/fake-maia.sh");
/** @type {{ after: Recording; before: Recording }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/board-task-text.json"),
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

/** The right-to-left override (U+202E) a cleaned line must not hold. */
const OVERRIDE = String.fromCodePoint(8238);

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
const verdict = ({ from = "after", record = true, run, world } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  /** @type {Recording} */
  const recording = JSON.parse(JSON.stringify(recorded[from]));
  world?.(recording.world);
  run?.(recording.record);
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

/** The goal a delegation's dry run previewed, which a case changes in place. @param {Delegation} delegation @returns {Goal} */
const goalOf = (delegation) =>
  /** @type {Goal} */ (delegation.preview.result?.goal);

/** The checklist's definition of done, which a case changes in place. @param {Run} run @returns {Line[]} */
const checklistDone = (run) => goalOf(run.checklist).dod ?? [];

/** The Workspace's task list, which a case changes in place. @param {World} world @returns {Listed} */
const listedIn = (world) => {
  const [, reply] = /** @type {World[number]} */ (world[0]);
  return reply.body.result.result;
};

/** A refusal the Node made, after the CLI sent the blank text. */
const NODE_REFUSAL = { code: 70, error: "frame_invalid" };

/** @type {ReadonlyArray<Readonly<[string, Change, RegExp]>>} */
const MISTAKES = [
  [
    "the canary before the fix",
    { from: "before" },
    /board tasks create with a text of whitespace alone exited 0 with "no error", not 64 with invalid_argument/u,
  ],
  [
    "a create of a blank task that the Node refused, not the CLI",
    { run: (run) => Object.assign(run.refused.create, NODE_REFUSAL) },
    /board tasks create .* exited 70 with "frame_invalid"/u,
  ],
  [
    "an update to a blank text that went through",
    {
      run: (run) => {
        run.refused.update = { code: 0, result: {} };
      },
    },
    /board tasks update .* exited 0 with "no error"/u,
  ],
  [
    "a plan of a blank task refused for another reason",
    {
      run: (run) => {
        run.refused.plan.error = "board_plan_invalid";
      },
    },
    /board tasks plan .* exited 64 with "board_plan_invalid"/u,
  ],
  [
    "a run that recorded no update",
    {
      run: (run) => {
        Reflect.deleteProperty(run.refused, "update");
      },
    },
    /board tasks update .* exited nothing with "no error"/u,
  ],
  [
    "a dry run of the blank task the Node refused",
    {
      run: (run) => {
        run.blank.preview = { ...NODE_REFUSAL };
      },
    },
    /the dry run of the blank task's delegation exited 70 with "frame_invalid"/u,
  ],
  [
    "a blank task's goal of its own blank text",
    {
      run: (run) => {
        goalOf(run.blank).text = "   ";
      },
    },
    /the blank task's goal reads " {3}", not "Work on board task thread_\w+\."/u,
  ],
  [
    "a blank task's goal that names another task",
    {
      run: (run) => {
        goalOf(run.blank).text =
          `Work on board task ${String(run.checklist.task)}.`;
      },
    },
    /the blank task's goal reads "Work on board task task_\w+\.", not/u,
  ],
  [
    "a blank task with no definition of done",
    {
      run: (run) => {
        goalOf(run.blank).dod = [];
      },
    },
    /the blank task's definition of done is \[\], not/u,
  ],
  [
    "a preview of another task",
    {
      run: (run) => {
        Object.assign(run.blank.preview.result ?? {}, {
          taskId: run.checklist.task,
        });
      },
    },
    /the dry run of the blank task previewed "task_\w+" on "codex-cli", not "thread_\w+"/u,
  ],
  [
    "a preview on another harness",
    {
      run: (run) => {
        Object.assign(run.checklist.preview.result ?? {}, {
          executor: "claude-code",
        });
      },
    },
    /the dry run of the checklist task previewed .* on "claude-code", not/u,
  ],
  [
    "a checklist line that keeps the override",
    {
      run: (run) => {
        const [first] = checklistDone(run);
        if (first !== undefined)
          first.text = `Check the ${OVERRIDE}override line`;
      },
    },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a checklist that keeps the zero-width space line as a blank one",
    {
      run: (run) => {
        checklistDone(run).splice(1, 0, { text: "" });
      },
    },
    /the checklist task's definition of done is \["Check the override line","","Close the CRLF line"/u,
  ],
  [
    "a checklist line that keeps its carriage return",
    {
      run: (run) => {
        const [, second] = checklistDone(run);
        if (second !== undefined) second.text = "Close the CRLF line\r";
      },
    },
    /the checklist task's definition of done is \["Check the override line","Close the CRLF line\\r"/u,
  ],
  [
    "a long line cut one character past the bound",
    {
      run: (run) => {
        const last = checklistDone(run)[2];
        if (last !== undefined) last.text = "é".repeat(513);
      },
    },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a long line cut short of the bound",
    {
      run: (run) => {
        const last = checklistDone(run)[2];
        if (last !== undefined) last.text = "é".repeat(511);
      },
    },
    /the checklist task's definition of done is .*, not/u,
  ],
  [
    "a checklist that dropped its long line",
    {
      run: (run) => {
        checklistDone(run).pop();
      },
    },
    /the checklist task's definition of done is \["Check the override line","Close the CRLF line"\], not/u,
  ],
  [
    "a Workspace that kept a blank task",
    {
      world: (world) => {
        listedIn(world).items.push({ id: "task_blank" });
      },
    },
    /the Workspace holds the tasks .*"task_blank".*, not the story's/u,
  ],
  [
    "a Workspace that lost the checklist task",
    {
      run: (run) => {
        run.checklist.task = "task_elsewhere";
        Object.assign(run.checklist.preview.result ?? {}, {
          taskId: "task_elsewhere",
        });
      },
    },
    /the Workspace holds the tasks .*, not the story's .*"task_elsewhere"/u,
  ],
  [
    "a run that recorded no Workspace",
    {
      run: (run) => {
        Reflect.deleteProperty(run, "workspace");
      },
    },
    /the runner recorded no Workspace/u,
  ],
];

void test("passes on what the canary with the fix did", () => {
  assert.deepEqual(verdict(), { reason: "", status: 0 });
});

MISTAKES.forEach(([name, change, reason]) => {
  void test(`fails on ${name}`, () => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, said);
    assert.match(said, reason);
  });
});

void test("cannot judge a run with no record", () => {
  assert.equal(verdict({ record: false }).status, 3);
});
