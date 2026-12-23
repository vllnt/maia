import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import { draftStep, prePushOutcome } from "./pre-push.mjs";

const growth = "Growth-Accepted: format-2 receipt checks";
const terms = { ["MAIA_GEN_DENYLIST"]: "acmeprivate" };

/**
 * A fixture repository whose branch adds one commit carrying a
 * Growth-Accepted trailer to `initial`, and a draft file beside it.
 * @param {import("node:test").TestContext} context
 */
const draftRepository = (context) => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "maia-pre-push-draft-")),
  );
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  writeFileSync(join(root, "initial"), "initial\n");
  git(["add", "initial"]);
  git(["commit", "--quiet", "--message", "chore: initial"]);
  const initial = git(["rev-parse", "HEAD"]);
  writeFileSync(join(root, "change"), "change\n");
  git(["add", "change"]);
  git(["commit", "--quiet", "--message", `feat: a change\n\n${growth}`]);
  const branch = git(["symbolic-ref", "--short", "HEAD"]);
  /** @param {string} body @param {string} [title] */
  const name = (body, title) => {
    writeFileSync(join(root, "draft.md"), body);
    git(["config", `branch.${branch}.pullRequestBodyFile`, "draft.md"]);
    if (title !== undefined) {
      git(["config", `branch.${branch}.pullRequestTitle`, title]);
    }
  };
  return { branch, git, initial, name, root };
};

/** @param {Promise<import("../hook/hook.mjs").StepResult> | undefined} step */
const settled = async (step) => {
  assert.notEqual(step, undefined, "the branch names a draft");
  return await /** @type {Promise<import("../hook/hook.mjs").StepResult>} */ (
    step
  );
};

void test("a branch that names no draft has no draft step", (context) => {
  const { initial, root } = draftRepository(context);
  assert.equal(draftStep(root, initial, terms), undefined);
});

void test("refuses a draft whose last paragraph lacks a trailer the commits carry, and passes it once added", async (context) => {
  const { initial, name, root } = draftRepository(context);
  name("No row: a fixture.\n\nWhat changes.\n", "feat: a change");
  const missing = await settled(draftStep(root, initial, terms));
  assert.equal(missing.name, "Pull request draft");
  assert.deepEqual(missing.problems, [`Add to the last paragraph: ${growth}`]);
  assert.match(missing.fix ?? "", /pullRequestBodyFile\), and push again$/u);
  name(`No row: a fixture.\n\nWhat changes.\n\n${growth}\n`);
  const fixed = await settled(draftStep(root, initial, terms));
  assert.deepEqual([fixed.problems, fixed.notes], [[], []]);
});

void test("refuses a draft it cannot read, a title CI refuses and private text", async (context) => {
  const { branch, git, initial, name, root } = draftRepository(context);
  name(`Body.\n\n${growth}\n`, "a title without a type");
  const title = await settled(draftStep(root, initial, terms));
  assert.match(title.problems[0] ?? "", /^Fix the title: /u);
  name(`Body naming acmeprivate.\n\n${growth}\n`, "feat: a change");
  const text = await settled(draftStep(root, initial, terms));
  assert.match(text.problems[0] ?? "", /^Remove from the text: /u);
  const unverified = await settled(draftStep(root, initial, {}));
  assert.ok((unverified.notes ?? []).length > 0, "no term list, a note");
  git(["config", `branch.${branch}.pullRequestBodyFile`, "missing.md"]);
  const unread = await settled(draftStep(root, initial, terms));
  assert.match(unread.problems[0] ?? "", /^cannot read the draft: /u);
});

void test("a refused draft stops the push before the gate", async (context) => {
  const { initial, name, root } = draftRepository(context);
  name("No row: a fixture.\n\nWhat changes.\n", "feat: a change");
  /** @type {Array<string | undefined>} */
  const gateCalls = [];
  const outcome = await prePushOutcome({
    base: initial,
    draft: (base) => draftStep(root, base, terms),
    gate: (since) => {
      gateCalls.push(since);
      return Promise.resolve({ name: "gate", problems: [], seconds: 0 });
    },
    input: new Error("no list"),
    remote: "origin",
    root,
  });
  assert.deepEqual(gateCalls, []);
  assert.equal(outcome.summary, "the pull request draft fails a check CI runs");
  assert.deepEqual(
    outcome.steps.map(({ name: step }) => step),
    ["Commit signatures", "Pull request draft"],
  );
});
