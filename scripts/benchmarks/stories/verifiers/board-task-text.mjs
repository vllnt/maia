import { readFileSync } from "node:fs";

import {
  environment,
  expect,
  read,
  sessions,
  unsupported,
  verify,
} from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the
 * Workspace; how the CLI answered a create, an update and a plan of a task
 * whose text holds whitespace alone, and how the Node answered a create
 * sent past the CLI; the task the update named; and the task a post of
 * spaces became and a person's task with a checklist. The verifier asks
 * the Node for the rest: each task's delegation preview, the titled
 * task, the Workspace's tasks and the Sessions.
 * @typedef {Readonly<{ code?: unknown; error?: unknown }>} Answer
 * @typedef {Readonly<{ code?: unknown; status?: unknown }>} Posted
 * @typedef {Readonly<{ dod?: ReadonlyArray<Readonly<{ text?: unknown }>>; text?: unknown }>} Goal
 * @typedef {Readonly<{ executor?: unknown; goal?: Goal; taskId?: unknown }>} Preview
 * @typedef {Readonly<{ revision?: unknown; state?: unknown; text?: unknown; title?: unknown }>} Task
 * @typedef {Readonly<{ task?: unknown }>} Delegation
 * @typedef {Readonly<{ create?: Answer; node?: Posted; plan?: Answer; titled?: unknown; update?: Answer }>} Refused
 * @typedef {Readonly<{ blank?: Delegation; checklist?: Delegation; refused?: Refused; workspace?: unknown }>} Run
 * @typedef {Readonly<{ blank: string; checklist: string; titled: string }>} Ids
 */

/**
 * The refusals board.mdx documents for a text of whitespace alone: the
 * CLI's, before it sends the text, and the Node's.
 */
const REFUSALS = [
  { code: 64, error: "invalid_argument" },
  { code: 70, error: "frame_invalid" },
];

/** The HTTP status of the Node's `frame_invalid`. */
const BAD_REQUEST = 400;

/** The title of the task whose text the story tried to blank. */
const TITLE = "Check the board task text.";

/** The definition of done of a task whose text holds no open checklist line. */
const DEFAULT_DONE = "PR merged, or the result stated";

/** The person and laptop emoji, joined, and a non-joiner (U+200C). */
const CODER = `${String.fromCodePoint(128_105)}${String.fromCodePoint(8205)}${String.fromCodePoint(128_187)}`;
const NON_JOINER = String.fromCodePoint(8204);

/**
 * The definition of done the checklist task drafts: the override, the
 * carriage return and the separators dropped, the joiners kept, the
 * zero-width space line skipped, and each long line cut to the whole
 * characters within 1,024 bytes.
 */
const CHECKLIST_DONE = [
  "Check the override line",
  "Close the CRLF line",
  `Keep the ${CODER} and a${NON_JOINER}b joiners`,
  "Drop theline and theparagraph separators",
  "é".repeat(512),
  "a".repeat(1022),
];

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no board tasks");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** The story's three tasks, distinct. @param {Run} run @returns {Ids} */
const idsOf = ({ blank, checklist, refused }) => {
  const ids = {
    blank: blank?.task,
    checklist: checklist?.task,
    titled: refused?.titled,
  };
  const all = Object.values(ids);
  expect(
    all.every((id) => typeof id === "string" && id !== "") &&
      new Set(all).size === 3,
    `the run names no three tasks: ${shown(ids)}`,
  );
  return /** @type {Ids} */ (ids);
};

/**
 * The CLI refused each blank text as board.mdx documents, and the Node
 * refused the create sent past the CLI as `frame_invalid`.
 * @param {Refused | undefined} refused
 */
const checkRefused = (refused) => {
  const commands = /** @type {const} */ (["create", "update", "plan"]);
  commands.forEach((command) => {
    const answer = refused?.[command];
    expect(
      REFUSALS.some(
        ({ code, error }) => answer?.code === code && answer.error === error,
      ),
      `board tasks ${command} with a text of whitespace alone exited ${shown(answer?.code)} with ${shown(answer?.error ?? "no error")}, not 64 with invalid_argument or 70 with frame_invalid`,
    );
  });
  const node = refused?.node;
  expect(
    node?.status === BAD_REQUEST && node.code === "frame_invalid",
    `the Node answered a create of whitespace alone sent past the CLI with ${shown(node?.status)} and ${shown(node?.code ?? "no error")}, not ${String(BAD_REQUEST)} with frame_invalid`,
  );
};

/** `board tasks show` of `task`, from the Node. @param {string} task @returns {Task} */
const shownTask = (task) =>
  /** @type {{ task?: Task }} */ (read("board", "tasks", "show", task)).task ??
  {};

/** The titled task kept its text and its first revision. @param {Ids} ids */
const checkTitled = ({ titled }) => {
  const task = shownTask(titled);
  expect(
    task.title === TITLE && task.revision === "1" && task.state === "ready",
    `the titled task reads ${shown(task.title)}, ${shown(task.state)} at revision ${shown(task.revision)}, not ${shown(TITLE)}, ready at 1`,
  );
};

/**
 * The Node's preview of a delegation of `task` to the stand-in's harness,
 * asked again. @param {string} task @param {string} name @returns {Goal}
 */
const previewOf = (task, name) => {
  const preview = /** @type {Preview} */ (
    read(
      "board",
      "tasks",
      "delegate",
      task,
      "--harness",
      "codex-cli",
      "--dry-run",
    )
  );
  expect(
    preview.taskId === task && preview.executor === "codex-cli",
    `the dry run of the ${name} task previewed ${shown(preview.taskId)} on ${shown(preview.executor)}, not ${task} on codex-cli`,
  );
  return preview.goal ?? {};
};

/** The text of each line of a goal's definition of done. @param {Goal} goal */
const doneOf = (goal) => (goal.dod ?? []).map(({ text }) => text);

/**
 * The blank task's goal names it and keeps the default definition of
 * done. @param {Ids} ids
 */
const checkBlank = ({ blank }) => {
  const goal = previewOf(blank, "blank");
  const named = `Work on board task ${blank}.`;
  expect(
    goal.text === named,
    `the blank task's goal reads ${shown(goal.text)}, not ${shown(named)}`,
  );
  expect(
    shown(doneOf(goal)) === shown([DEFAULT_DONE]),
    `the blank task's definition of done is ${shown(doneOf(goal))}, not ${shown([DEFAULT_DONE])}`,
  );
};

/**
 * The checklist task's goal is its text, and its definition of done
 * holds its open lines, whole and clean. @param {Ids} ids
 */
const checkChecklist = ({ checklist }) => {
  const goal = previewOf(checklist, "checklist");
  const { text } = shownTask(checklist);
  expect(
    typeof text === "string" && goal.text === text,
    `the checklist task's goal reads ${shown(goal.text)}, not its text ${shown(text)}`,
  );
  const done = doneOf(goal);
  expect(
    shown(done) === shown(CHECKLIST_DONE),
    `the checklist task's definition of done is ${shown(done)}, not ${shown(CHECKLIST_DONE)}`,
  );
};

/**
 * The Workspace holds the three tasks the story made, each ready, and none
 * of the refused ones, on one page. @param {unknown} workspace @param {Ids} ids
 */
const checkWorkspace = (workspace, { blank, checklist, titled }) => {
  expect(typeof workspace === "string", "the runner recorded no Workspace");
  /** @type {{ items?: ReadonlyArray<{ id?: unknown; state?: unknown }>; nextCursor?: unknown }} */
  const listed = /** @type {never} */ (
    read("board", "tasks", "list", "--workspace", workspace)
  );
  expect(
    listed.nextCursor === undefined,
    `the Workspace's tasks run past one page, to ${shown(listed.nextCursor)}`,
  );
  const held = (listed.items ?? [])
    .map(({ id, state }) => `${String(id)} ${String(state)}`)
    .toSorted();
  const made = [titled, blank, checklist].map((id) => `${id} ready`).toSorted();
  expect(
    shown(held) === shown(made),
    `the Workspace holds the tasks ${shown(held)}, not the story's ${shown(made)}`,
  );
};

/** The dry runs started no Session. */
const checkNoSession = () => {
  const started = sessions().length;
  expect(started === 0, `the Node holds ${String(started)} Sessions, not 0`);
};

verify(import.meta.url, () => {
  const run = recorded();
  const ids = idsOf(run);
  checkRefused(run.refused);
  checkTitled(ids);
  checkBlank(ids);
  checkChecklist(ids);
  checkWorkspace(run.workspace, ids);
  checkNoSession();
});
