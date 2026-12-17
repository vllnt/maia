import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): the
 * Workspace; the exit code and error code of a create, an update and a plan
 * of a task whose text holds whitespace alone, and the task the update
 * named; and, for a post of spaces turned into a task and for a person's
 * task with a checklist, the task and the dry run of its delegation. The
 * verifier checks the CLI refused each blank text before it reached the Node,
 * the blank task's goal names it, the checklist's definition of done holds
 * whole, clean lines, and the Workspace holds the story's three tasks and
 * no other.
 * @typedef {Readonly<{ code?: unknown; error?: unknown; result?: unknown }>} Answer
 * @typedef {Readonly<{ dod?: ReadonlyArray<Readonly<{ text?: unknown }>>; text?: unknown }>} Goal
 * @typedef {Readonly<{ executor?: unknown; goal?: Goal; taskId?: unknown }>} Preview
 * @typedef {Readonly<{ preview?: Answer; task?: unknown }>} Delegation
 * @typedef {Readonly<{ create?: Answer; plan?: Answer; titled?: unknown; update?: Answer }>} Refused
 * @typedef {Readonly<{ blank?: Delegation; checklist?: Delegation; refused?: Refused; workspace?: unknown }>} Run
 */

/** The code and exit of a command whose input the CLI refuses before it sends it. */
const INVALID = "invalid_argument";
const USAGE_EXIT = 64;

/** The definition of done of a task whose text holds no open checklist line. */
const DEFAULT_DONE = "PR merged, or the result stated";

/**
 * The definition of done the checklist task drafts: the override and the
 * carriage return dropped, the zero-width space line skipped, and the long
 * line cut to the whole characters within 1,024 bytes.
 */
const CHECKLIST_DONE = [
  "Check the override line",
  "Close the CRLF line",
  "é".repeat(512),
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

/**
 * The CLI refused each blank text as an invalid argument, before it sent
 * it. @param {Refused | undefined} refused
 */
const checkRefused = (refused) => {
  const commands = /** @type {const} */ (["create", "update", "plan"]);
  commands.forEach((command) => {
    const answer = refused?.[command];
    expect(
      answer?.code === USAGE_EXIT && answer.error === INVALID,
      `board tasks ${command} with a text of whitespace alone exited ${shown(answer?.code)} with ${shown(answer?.error ?? answer?.result)}, not ${String(USAGE_EXIT)} with ${INVALID}`,
    );
  });
};

/**
 * The dry run of a delegation answered a preview of `task` for the
 * stand-in's harness. @param {Delegation | undefined} delegation @param {string} name
 * @returns {Goal}
 */
const previewOf = (delegation, name) => {
  const answer = delegation?.preview;
  expect(
    answer?.code === 0,
    `the dry run of the ${name} task's delegation exited ${shown(answer?.code)} with ${shown(answer?.error)}`,
  );
  const preview = /** @type {Preview | undefined} */ (answer.result);
  expect(
    typeof delegation?.task === "string" &&
      preview?.taskId === delegation?.task &&
      preview.executor === "codex-cli",
    `the dry run of the ${name} task previewed ${shown(preview?.taskId)} on ${shown(preview?.executor)}, not ${shown(delegation?.task)} on codex-cli`,
  );
  return preview.goal ?? {};
};

/** The text of each line of a goal's definition of done. @param {Goal} goal */
const doneOf = (goal) => (goal.dod ?? []).map(({ text }) => text);

/**
 * The blank task's goal names it and keeps the default definition of
 * done. @param {Delegation | undefined} delegation
 */
const checkBlank = (delegation) => {
  const goal = previewOf(delegation, "blank");
  const named = `Work on board task ${String(delegation?.task)}.`;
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
 * The checklist task's definition of done holds its open lines, whole and
 * clean. @param {Delegation | undefined} delegation
 */
const checkChecklist = (delegation) => {
  const done = doneOf(previewOf(delegation, "checklist"));
  expect(
    shown(done) === shown(CHECKLIST_DONE),
    `the checklist task's definition of done is ${shown(done)}, not ${shown(CHECKLIST_DONE)}`,
  );
};

/**
 * The Workspace holds the three tasks the story made, and none of the
 * refused ones. @param {Run} run
 */
const checkWorkspace = ({ blank, checklist, refused, workspace }) => {
  expect(typeof workspace === "string", "the runner recorded no Workspace");
  /** @type {{ items?: ReadonlyArray<{ id?: unknown }> }} */
  const listed = /** @type {never} */ (
    read("board", "tasks", "list", "--workspace", workspace)
  );
  const held = (listed.items ?? []).map(({ id }) => id).toSorted();
  const made = [refused?.titled, blank?.task, checklist?.task].toSorted();
  expect(
    shown(held) === shown(made),
    `the Workspace holds the tasks ${shown(held)}, not the story's ${shown(made)}`,
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  checkRefused(run.refused);
  checkBlank(run.blank);
  checkChecklist(run.checklist);
  checkWorkspace(run);
});
