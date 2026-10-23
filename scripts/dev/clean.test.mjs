import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { gitFixtureInjectedEnvironmentEntries } from "../lib/git-fixture-environment.mjs";
import { runIsolatedGit } from "../lib/process.mjs";

import {
  buildOutputs,
  landedIn,
  parseCleanArguments,
  planWorktrees,
} from "./clean.mjs";
import { labDirectories, planLab, writeLab } from "./lab/record.mjs";
import { createWorktree } from "./worktree.mjs";

/**
 * The code under test runs Git with the user's configuration; keep global and
 * system configuration (hooks, signing) out of these fixtures.
 */
Object.assign(
  process.env,
  Object.fromEntries(gitFixtureInjectedEnvironmentEntries),
);

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd: root });

/** @param {string} root @param {string} file */
const commitFile = (root, file) => {
  writeFileSync(join(root, file), `${file}\n`);
  git(root, ["add", file]);
  git(root, ["commit", "--quiet", "--message", `add ${file}`]);
};

/** @typedef {Readonly<{ create: (name: string, branch?: string) => string; root: string; sandbox: string }>} Sandbox */

/**
 * A repository with isolation support, as `pnpm dev:worktree` expects.
 * @returns {Sandbox}
 */
const createSandbox = () => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-clean-")));
  const root = join(sandbox, "repo");
  mkdirSync(join(root, "scripts", "dev"), { recursive: true });
  git(root, ["init", "--quiet", "--initial-branch=main"]);
  git(root, ["config", "user.email", "tooling-test@example.invalid"]);
  git(root, ["config", "user.name", "Maia tooling test"]);
  writeFileSync(join(root, ".gitignore"), ".cache/\n.env\nnode_modules/\n");
  writeFileSync(join(root, "scripts", "dev", "isolation.mjs"), "export {};\n");
  git(root, ["add", "--all"]);
  git(root, ["commit", "--quiet", "--message", "initial"]);
  /** @param {string} name @param {string} [branch] */
  const create = (name, branch) =>
    createWorktree({
      ...(branch === undefined ? {} : { branch }),
      environment: { ["MAIA_DEV_TURBO_CACHE"]: join(sandbox, "shared") },
      install: () => {
        /* No dependencies in the fixture. */
      },
      name,
      root,
    }).path;
  return { create, root, sandbox };
};

void test("parses the clean options and refuses unknown ones", () => {
  assert.deepEqual(parseCleanArguments([]), {
    apply: false,
    base: "origin/main",
    builds: false,
  });
  assert.deepEqual(
    parseCleanArguments(["--yes", "--builds", "--base", "main"]),
    {
      apply: true,
      base: "main",
      builds: true,
    },
  );
  ["--force", "--store", "--base", "--base --yes"].forEach((argument) => {
    assert.throws(
      () => parseCleanArguments(argument.split(" ")),
      /Usage: pnpm dev:clean/u,
    );
  });
});

/**
 * Dev worktrees in each state dev:clean judges: landed by a merge or a
 * squash, open, landed with a draft Git config hides, without commits, with a
 * running dev Node, landed with an ignored `.env`, and landed on a branch other
 * than its own.
 * @param {Sandbox} sandbox
 * @returns {Readonly<Record<string, string>>}
 */
const stageWorktrees = ({ create, root }) => {
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const entries = [
    ...["merged", "squashed", "open", "dirty", "fresh", "busy", "secret"].map(
      (name) => /** @type {const} */ ([name, create(name)]),
    ),
    ["adopted", create("adopted", "feature/adopted")],
  ];
  const paths = Object.fromEntries(entries);
  ["merged", "squashed", "open", "dirty", "busy", "secret", "adopted"].forEach(
    (name) => {
      commitFile(String(paths[name]), `${name}.txt`);
    },
  );
  writeFileSync(join(String(paths.dirty), "draft.txt"), "draft\n");
  writeFileSync(join(String(paths.secret), ".env"), "TOKEN=1\n");
  git(root, ["config", "status.showUntrackedFiles", "no"]);
  git(root, ["merge", "--quiet", "--ff-only", "wt/merged"]);
  git(root, ["merge", "--quiet", "--squash", "wt/squashed"]);
  git(root, ["commit", "--quiet", "--message", "squash"]);
  ["wt/dirty", "wt/busy", "wt/secret", "feature/adopted"].forEach((branch) => {
    git(root, ["merge", "--quiet", "--no-edit", branch]);
  });
  return paths;
};

/** A runtime directory whose Node descriptor names a live process. @param {string} sandbox */
const runningNodeDirectory = (sandbox) => {
  const running = join(sandbox, "running");
  mkdirSync(running);
  writeFileSync(
    join(running, "connection.json"),
    JSON.stringify({ pid: process.pid }),
  );
  return running;
};

/** @param {ReadonlyArray<import("./clean.mjs").WorktreeVerdict>} verdicts @returns {Record<string, string>} */
const reasonsByName = (verdicts) =>
  Object.fromEntries(
    verdicts.map(({ entry, reason }) => [entry.isolation?.name ?? "", reason]),
  );

/** Why each staged worktree that holds work stays. */
const keepReasons = {
  adopted: "on feature/adopted, not wt/adopted",
  busy: "dev Node running",
  dirty: "uncommitted changes",
  fresh: "no commits yet",
  open: "wt/open is not in main",
  secret: "ignored files no build restores: .env",
};

void test("removes only clean, stopped dev worktrees whose work landed", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const paths = stageWorktrees(sandbox);
  const running = runningNodeDirectory(sandbox.sandbox);
  const plan = planWorktrees({
    base: "main",
    cwd: root,
    locate: (profile) => (profile.startsWith("dev-busy-") ? running : root),
    root,
  });
  assert.deepEqual(reasonsByName(plan.remove), {
    merged: "wt/merged is in main",
    squashed: "wt/squashed is in main",
  });
  assert.deepEqual(reasonsByName(plan.keep), keepReasons);
  const inside = planWorktrees({
    base: "main",
    cwd: String(paths.merged),
    root,
  });
  assert.equal(reasonsByName(inside.keep).merged, "you are in it");
});

/** @param {string} root @param {string} temporary */
const twoNodeLab = (root, temporary) =>
  planLab({ count: 2, root, suffix: () => "abcdef", tmpdir: temporary });

/**
 * A worktree whose work landed in main, with a two-Node lab record; the
 * second Node's runtime directory exists, so a test can start that Node.
 * @param {import("node:test").TestContext} context
 */
const stageLabbed = (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const path = sandbox.create("labbed");
  commitFile(path, "labbed.txt");
  git(root, ["merge", "--quiet", "--ff-only", "wt/labbed"]);
  const lab = twoNodeLab(path, sandbox.sandbox);
  writeLab(path, lab);
  const runtime =
    lab.nodes.map((node) => labDirectories(node, lab).runtime).at(1) ?? "";
  mkdirSync(runtime, { recursive: true });
  return {
    path,
    plan: () =>
      planWorktrees({
        base: "main",
        cwd: root,
        locate: () => join(sandbox.sandbox, "stopped"),
        root,
      }),
    runtime,
  };
};

void test("keeps a landed worktree while a lab Node runs", (context) => {
  const { plan, runtime } = stageLabbed(context);
  writeFileSync(
    join(runtime, "connection.json"),
    JSON.stringify({ pid: process.pid }),
  );
  const busy = plan();
  assert.deepEqual(reasonsByName(busy.keep), { labbed: "lab Node 2 running" });
  assert.deepEqual(reasonsByName(busy.remove), {});
});

void test("removes a landed worktree once its lab Nodes stopped", (context) => {
  const { plan } = stageLabbed(context);
  const idle = plan();
  assert.deepEqual(reasonsByName(idle.keep), {});
  assert.deepEqual(reasonsByName(idle.remove), {
    labbed: "wt/labbed is in main",
  });
});

void test("keeps a landed worktree whose lab record fails to parse", (context) => {
  const { path, plan } = stageLabbed(context);
  writeFileSync(join(path, ".cache", "dev", "lab", "lab.json"), "not json");
  assert.deepEqual(reasonsByName(plan().keep), {
    labbed: "lab Node record unknown",
  });
});

void test("tells a merge from a squash with the same patch", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  stageWorktrees(sandbox);
  assert.deepEqual(
    ["wt/merged", "wt/squashed", "wt/open"].map((branch) =>
      landedIn(sandbox.root, branch, "main"),
    ),
    ["merged", "squashed", undefined],
  );
});

void test("a squash main reverted, or one that differs in spacing, has not landed", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  commitFile(create("reverted"), "reverted.txt");
  git(root, ["merge", "--quiet", "--squash", "wt/reverted"]);
  git(root, ["commit", "--quiet", "--message", "squash"]);
  git(root, ["revert", "--no-edit", "HEAD"]);
  const spaced = create("spaced");
  writeFileSync(join(spaced, "line.txt"), "a b\n");
  writeFileSync(join(root, "line.txt"), "a  b\n");
  [spaced, root].forEach((checkout) => {
    git(checkout, ["add", "line.txt"]);
    git(checkout, ["commit", "--quiet", "--message", "add line"]);
  });
  assert.deepEqual(
    ["wt/reverted", "wt/spaced"].map((branch) =>
      landedIn(root, branch, "main"),
    ),
    [undefined, undefined],
  );
});

/** Ignored files a checkout holds: outputs, dependencies, a cache, a secret. @param {string} root */
const writeIgnoredFiles = (root) => {
  writeFileSync(
    join(root, ".gitignore"),
    ".cache/\n.env\nnode_modules/\ndist/\n.next/\n*.tsbuildinfo\ntarget/\n",
  );
  [
    "dist",
    "apps/site/.next",
    "apps/desktop/src-tauri/target",
    "node_modules/pkg/dist",
    "apps/site/node_modules/dist",
    ".cache/dev/maia-home",
  ].forEach((path) => {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, "file"), "x\n");
  });
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  writeFileSync(join(root, "apps", "site", "tsconfig.tsbuildinfo"), "{}\n");
};

void test("lists ignored build outputs but never dependencies, caches or secrets", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  writeIgnoredFiles(root);
  assert.deepEqual(
    buildOutputs(root)
      .map((path) => path.slice(root.length + 1))
      .toSorted(),
    [
      "apps/desktop/src-tauri/target",
      "apps/site/.next",
      "apps/site/tsconfig.tsbuildinfo",
      "dist",
    ],
  );
});
