import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { cli, runProgram, textAt } from "./measure-node.mjs";
import { at } from "./onboarding-drive.mjs";
import { verifiedKpi } from "./verified-story.mjs";

/**
 * The board-task-text story, on a default Node: the CLI refuses a task
 * text of whitespace alone when a person creates, updates or plans a task, and a
 * delegation drafts a goal from any task. A post of spaces, turned into a
 * task, drafts `Work on board task <id>.`; a task whose checklist holds a
 * right-to-left override, a line of a zero-width space alone, a CRLF line
 * and a line past the goal's line bound in multi-byte text drafts a
 * definition of done of whole, clean lines. Each delegation is a dry run,
 * so no Session starts.
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").Ready} Ready
 * @typedef {Readonly<{ code: number | null; error?: string; result?: unknown }>} Answer a `maia --json` call's exit code, and the error code it printed or the Node's answer
 */

/** The board path the story's tasks sit under. */
const PATH = "proof/text";

/** A task text of whitespace alone: spaces, a newline, a tab. */
export const BLANK = "  \n\t ";

/** The title of the task whose text the story then tries to blank. */
const TITLE = "Check the board task text.";

/**
 * A text past the goal's 1,024-byte line bound: 600 two-byte characters,
 * whole characters up to the bound being 512 of them.
 */
export const LONG_LINE = "é".repeat(600);

/**
 * A person's task with a checklist: a line with a right-to-left override,
 * a line of a zero-width space alone, a line that ends in CRLF and a line
 * past the bound.
 */
export const CHECKLIST = [
  "Clean the checklist lines.",
  "- [ ] Check the \u202Eoverride line",
  "- [ ] \u200B",
  "- [ ] Close the CRLF line\r",
  `- [ ] ${LONG_LINE}`,
].join("\n");

/**
 * The exit code of `maia --json <arguments>`, and the error code it printed
 * or the Node's answer; a refusal never fails the run.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<Answer>}
 */
export const answered = async (fixture, arguments_) => {
  const { code, stderr, stdout } = await runProgram(fixture, [
    "maia",
    "--json",
    ...arguments_,
  ]);
  try {
    const body = JSON.parse(stdout.trim() === "" ? stderr : stdout);
    const error = at(body, ["error", "code"]);
    if (typeof error === "string") return { code, error };
    return { code, result: at(body, ["result", "result"]) };
  } catch {
    return { code };
  }
};

/** The set-up Project's Workspace. @param {Ready} ready */
const workspaceOf = async (ready) =>
  textAt(
    await cli(ready.fixture, ["workspace", "list", "--project", ready.project]),
    ["items", "0", "id"],
  );

/**
 * `board tasks create` of a task with `text` in `workspace`.
 * @param {string} workspace @param {string} text
 */
const creating = (workspace, text) => [
  "board",
  "tasks",
  "create",
  "--workspace",
  workspace,
  "--path",
  PATH,
  "--text",
  text,
];

/**
 * A plan of one task with the blank text, written beside the fixture.
 * @param {Guarded} fixture
 */
const blankPlan = async (fixture) => {
  const plan = join(fixture.root, "board-task-text-plan.json");
  await writeFile(
    plan,
    JSON.stringify({ tasks: [{ key: "blank", path: PATH, text: BLANK }] }),
    { mode: 0o600 },
  );
  return plan;
};

/**
 * The three refusals: a create, an update of a task the story made and a
 * plan, each with the blank text.
 * @param {Guarded} fixture @param {string} workspace
 */
const refusals = async (fixture, workspace) => {
  const create = await answered(fixture, creating(workspace, BLANK));
  const titled = textAt(await cli(fixture, creating(workspace, TITLE)), [
    "task",
    "id",
  ]);
  const update = await answered(fixture, [
    "board",
    "tasks",
    "update",
    titled,
    "--text",
    BLANK,
    "--expected-revision",
    "1",
  ]);
  const plan = await answered(fixture, [
    "board",
    "tasks",
    "plan",
    await blankPlan(fixture),
    "--workspace",
    workspace,
  ]);
  return { create, plan, titled, update };
};

/**
 * A dry run of the delegation of `task` to the stand-in's harness.
 * @param {Guarded} fixture @param {string} task
 */
const previewOf = (fixture, task) =>
  answered(fixture, [
    "board",
    "tasks",
    "delegate",
    task,
    "--harness",
    "codex-cli",
    "--dry-run",
  ]);

/**
 * The two delegations: a post of spaces turned into a task, and a person's
 * task with the checklist.
 * @param {Guarded} fixture @param {string} workspace
 */
const delegations = async (fixture, workspace) => {
  const where = ["--workspace", workspace];
  const thread = textAt(
    await cli(fixture, ["board", "post", PATH, "   ", ...where]),
    ["thread", "id"],
  );
  const blank = textAt(
    await cli(fixture, ["board", "tasks", "create", thread, ...where]),
    ["task", "id"],
  );
  const checklist = textAt(await cli(fixture, creating(workspace, CHECKLIST)), [
    "task",
    "id",
  ]);
  return {
    blank: { preview: await previewOf(fixture, blank), task: blank },
    checklist: {
      preview: await previewOf(fixture, checklist),
      task: checklist,
    },
  };
};

/**
 * The board-task-text KPI: each run on its own fresh root. The clock
 * (`board-task-text`) runs from the Workspace's read to the verifier's
 * pass; the verifier reads the run's record (`MAIA_BENCH_EXPECTED`) and
 * the Workspace's tasks.
 */
export const boardTaskText = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    const workspace = await workspaceOf(ready);
    const run = {
      refused: await refusals(ready.fixture, workspace),
      workspace,
      ...(await delegations(ready.fixture, workspace)),
    };
    const path = join(ready.fixture.root, "board-task-text-run.json");
    await writeFile(path, JSON.stringify(run), { mode: 0o600 });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "a person's board task create, update and plan with a text of whitespace alone are each refused; a post of spaces turned into a task, and a task whose checklist holds a right-to-left override, a zero-width space line, a CRLF line and a line past 1,024 bytes, each delegate in a dry run to codex-cli: the verifier checks the goal names the task and the definition of done holds whole, clean lines, and that the Workspace holds only the tasks the story made",
  series: "board-task-text",
  story: "board-task-text",
});
