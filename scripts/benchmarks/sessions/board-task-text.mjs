import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { cli, runProgram, textAt } from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";
import {
  answerOf,
  fileUnder,
  loopbackApi,
  operation,
} from "../networking/reach-probe.mjs";
import { at } from "../onboarding/drive.mjs";

/**
 * The board-task-text story, on a default Node: the CLI refuses a task
 * text of whitespace alone when a person creates, updates or plans a task,
 * and so does the Node when a create reaches its operations API past the
 * CLI. A delegation drafts a goal from any task. A post of spaces, turned
 * into a task, drafts `Work on board task <id>.`; a task whose checklist
 * holds a right-to-left override, a line of a zero-width space alone, a
 * CRLF line, joiners, line and paragraph separators, and lines past the
 * goal's line bound in multi-byte text drafts a definition of done of
 * whole, clean lines. Each delegation is a dry run, so no Session starts;
 * the verifier asks the Node for each preview again.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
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
 * A text whose 4-byte character straddles the bound: 1,022 one-byte
 * characters, the emoji at bytes 1,023 to 1,026, then one more.
 */
export const STRADDLING_LINE = `${"a".repeat(1022)}${String.fromCodePoint(128_512)}b`;

/** Characters a checklist line holds, by code point. */
const OVERRIDE = String.fromCodePoint(8238);
const ZERO_WIDTH_SPACE = String.fromCodePoint(8203);
const JOINER = String.fromCodePoint(8205);
const NON_JOINER = String.fromCodePoint(8204);
const LINE_SEPARATOR = String.fromCodePoint(8232);
const PARAGRAPH_SEPARATOR = String.fromCodePoint(8233);
const CODER = `${String.fromCodePoint(128_105)}${JOINER}${String.fromCodePoint(128_187)}`;

/**
 * A person's task with a checklist: a line with a right-to-left override,
 * a line of a zero-width space alone, a line that ends in CRLF, a line
 * with a joiner and a non-joiner, a line with a line and a paragraph
 * separator, and two lines past the bound.
 */
export const CHECKLIST = [
  "Clean the checklist lines.",
  `- [ ] Check the ${OVERRIDE}override line`,
  `- [ ] ${ZERO_WIDTH_SPACE}`,
  "- [ ] Close the CRLF line\r",
  `- [ ] Keep the ${CODER} and a${NON_JOINER}b joiners`,
  `- [ ] Drop the${LINE_SEPARATOR}line and the${PARAGRAPH_SEPARATOR}paragraph separators`,
  `- [ ] ${LONG_LINE}`,
  `- [ ] ${STRADDLING_LINE}`,
].join("\n");

/** The command ID of the create the story sends past the CLI. */
const RAW_COMMAND = "board-task-text-past-the-cli";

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
 * What the Node answered a create of a task with the blank text, sent to
 * its operations API with the operator's bearer, as the SDK's HTTP
 * transport sends it: past the CLI's own check. The token never leaves
 * the run. @param {Guarded} fixture @param {string} workspace
 */
const pastTheCli = async (fixture, workspace) =>
  answerOf(await loopbackApi(fixture), {
    body: operation("board.task.create", {
      commandId: RAW_COMMAND,
      path: PATH,
      text: BLANK,
      workspaceId: workspace,
    }),
    headers: {
      authorization: `Bearer ${await fileUnder(fixture, "auth.token")}`,
    },
  });

/**
 * The four refusals: a create, an update of a task the story made and a
 * plan through the CLI, each with the blank text, and a create past it.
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
  const node = await pastTheCli(fixture, workspace);
  return { create, node, plan, titled, update };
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
  note: "a person's board task create, update and plan with a text of whitespace alone are each refused by the CLI, and a create sent past it by the Node; a post of spaces turned into a task, and a task whose checklist holds a right-to-left override, a zero-width space line, a CRLF line, joiners, line and paragraph separators and two lines past 1,024 bytes, each delegate in a dry run to codex-cli: the verifier asks the Node for each preview again and checks the goal names the task and the definition of done holds whole, clean lines, that the titled task kept its text, that the Workspace holds only the tasks the story made and that no Session started",
  series: "board-task-text",
  story: "board-task-text",
});
