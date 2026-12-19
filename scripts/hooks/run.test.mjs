import assert from "node:assert/strict";
import console from "node:console";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runGitHook } from "./run.mjs";

/** @param {import("node:test").TestContext} context */
const capture = (context) => {
  /** @type {Array<string>} */
  const errors = [];
  context.mock.method(console, "error", (/** @type {string} */ message) => {
    errors.push(message);
  });
  return errors;
};

/** @param {import("node:test").TestContext} context @param {boolean} installed */
const createRoot = (context, installed) => {
  const root = mkdtempSync(join(tmpdir(), "maia-hook-run-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  if (installed) {
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", ".modules.yaml"), "");
  }
  return root;
};

void test("runs the named hook with Git's arguments", async (context) => {
  /** @type {Array<ReadonlyArray<string>>} */
  const calls = [];
  const code = await runGitHook({
    arguments_: ["commit-msg", ".git/COMMIT_EDITMSG"],
    environment: {},
    load: {
      ["commit-msg"]: () =>
        Promise.resolve((arguments_) => {
          calls.push(arguments_);
          return Promise.resolve(0);
        }),
    },
    root: createRoot(context, true),
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, [[".git/COMMIT_EDITMSG"]]);
});

void test("MAIA_SKIP_HOOKS=1 skips the hook without loading it", async (context) => {
  const errors = capture(context);
  const code = await runGitHook({
    arguments_: ["pre-push"],
    environment: { ["MAIA_SKIP_HOOKS"]: "1" },
    load: { ["pre-push"]: () => Promise.reject(new Error("loaded")) },
    root: createRoot(context, false),
  });
  assert.equal(code, 0);
  assert.deepEqual(errors, ["pre-push: skipped because MAIA_SKIP_HOOKS=1."]);
});

void test("missing dependencies or an unknown hook fail with the fix", async (context) => {
  const errors = capture(context);
  const load = { ["pre-commit"]: () => Promise.reject(new Error("loaded")) };
  const missing = await runGitHook({
    arguments_: ["pre-commit"],
    environment: {},
    load,
    root: createRoot(context, false),
  });
  const unknown = await runGitHook({
    arguments_: ["post-merge"],
    environment: {},
    load,
    root: createRoot(context, true),
  });
  const oldNode = await runGitHook({
    arguments_: ["pre-commit"],
    environment: {},
    load,
    nodeVersion: "20.11.0",
    root: createRoot(context, true),
  });
  assert.deepEqual([missing, unknown, oldNode], [1, 1, 1]);
  assert.match(errors[0] ?? "", /run pnpm dev:setup[\s\S]*--no-verify/u);
  assert.equal(errors[1], 'Unknown Git hook "post-merge".');
  assert.match(errors[2] ?? "", /Git runs Node 20\.11\.0 from its PATH/u);
});

void test("dependencies linked from another checkout fail with the fix, before any hook runs pnpm", async (context) => {
  const errors = capture(context);
  const shared = createRoot(context, true);
  const root = createRoot(context, false);
  symlinkSync(join(shared, "node_modules"), join(root, "node_modules"));
  const code = await runGitHook({
    arguments_: ["pre-push"],
    environment: {},
    load: { ["pre-push"]: () => Promise.reject(new Error("loaded")) },
    root,
  });
  assert.equal(code, 1);
  assert.match(
    errors[0] ?? "",
    /node_modules links to [\s\S]*another checkout's[\s\S]*worktree\.mjs adopt[\s\S]*pnpm install --offline --frozen-lockfile/u,
  );
  assert.ok(
    existsSync(join(shared, "node_modules", ".modules.yaml")),
    "the shared dependencies stay as they were",
  );
});
