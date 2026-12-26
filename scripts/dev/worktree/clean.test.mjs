import assert from "node:assert/strict";
import console from "node:console";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { runIsolatedGit } from "../../lib/process.mjs";
import { gitFixtureInjectedEnvironmentEntries } from "../../lib/testing/git-fixture-environment.mjs";
import {
  developmentDirectories,
  ensureIsolation,
  orphanProfiles,
  userRuntime,
} from "../isolation.mjs";
import { labDirectories, planLab, writeLab } from "../lab/nodes/record.mjs";

import {
  buildOutputs,
  deleteBranchAt,
  mergedPullRequests,
  parseCleanArguments,
  planStrips,
  planWorktrees,
  removeFinished,
  removeOrphans,
  runClean,
  stripFinished,
  stripLanded,
} from "./clean.mjs";
import { createWorktree, removeWorktree } from "./worktree.mjs";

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

/** @param {string} root @param {string} ref */
const rev = (root, ref) => git(root, ["rev-parse", ref]).trim();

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
  writeFileSync(
    join(root, ".gitignore"),
    ".cache/\n.env\n.maia/dev/\n.next/\n.next-dev/\nnext-env.d.ts\nnode_modules/\n",
  );
  writeFileSync(join(root, "scripts", "dev", "isolation.mjs"), "export {};\n");
  git(root, ["add", "--all"]);
  git(root, ["commit", "--quiet", "--message", "initial"]);
  /** @param {string} name @param {string} [branch] */
  const create = (name, branch) =>
    createWorktree({
      base: "HEAD",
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
 * Worktrees on a branch of their own naming whose squash commit main holds:
 * one created at the commit that landed (one reflog entry), one whose file main
 * changed after the squash, and one with a commit past the squash. `heads`
 * holds each branch's tip when its squash merged, as GitHub reports it.
 * @param {Sandbox} sandbox
 * @returns {Readonly<{ heads: Readonly<Record<string, string>>; paths: Readonly<Record<string, string>> }>}
 */
const stageSquashed = ({ create, root }) => {
  git(root, ["switch", "--quiet", "--create", "scratch"]);
  commitFile(root, "resumed.txt");
  git(root, ["branch", "feature/resumed"]);
  git(root, ["switch", "--quiet", "main"]);
  git(root, ["branch", "--quiet", "-D", "scratch"]);
  const paths = {
    extended: create("extended", "feature/extended"),
    resumed: create("resumed", "feature/resumed"),
    shipped: create("shipped", "feature/shipped"),
  };
  commitFile(paths.shipped, "shipped.txt");
  commitFile(paths.extended, "extended.txt");
  const heads = Object.fromEntries(
    ["resumed", "shipped", "extended"].map((name) => {
      const head = git(root, ["rev-parse", `feature/${name}`]).trim();
      git(root, ["merge", "--quiet", "--squash", `feature/${name}`]);
      git(root, ["commit", "--quiet", "--message", `squash ${name}`]);
      return [`feature/${name}`, head];
    }),
  );
  writeFileSync(join(root, "shipped.txt"), "changed\n");
  git(root, ["commit", "--quiet", "--all", "--message", "change shipped"]);
  commitFile(paths.extended, "past.txt");
  return { heads, paths };
};

/**
 * What GitHub reports: each branch in `heads` had a merged pull request with
 * that tip.
 * @param {Readonly<Record<string, string>>} heads
 */
const merged = (heads) => (/** @type {string} */ branch) => ({
  heads: Object.hasOwn(heads, branch) ? [String(heads[branch])] : [],
});

/**
 * One worktree for each state a test stages, by name.
 * @param {Sandbox["create"]} create
 */
const createPaths = (create) => {
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const entries = [
    ...["merged", "squashed", "open", "dirty", "fresh", "busy", "secret"].map(
      (name) => /** @type {const} */ ([name, create(name)]),
    ),
    ["adopted", create("adopted", "feature/adopted")],
    ["pristine", create("pristine", "feature/pristine")],
  ];
  return Object.fromEntries(entries);
};

/**
 * Dev worktrees in each state dev:clean judges: landed by a merge or a
 * squash, open, landed with a draft Git config hides, without commits, with a
 * running dev Node, landed with an ignored `.env`, and landed on a branch
 * other than its own, merged or squashed, with and without work past it.
 * @param {Sandbox} sandbox
 * @returns {Readonly<{ heads: Readonly<Record<string, string>>; paths: Readonly<Record<string, string>> }>}
 */
const stageWorktrees = (sandbox) => {
  const { create, root } = sandbox;
  const paths = createPaths(create);
  ["merged", "squashed", "open", "dirty", "busy", "secret", "adopted"].forEach(
    (name) => {
      commitFile(String(paths[name]), `${name}.txt`);
    },
  );
  writeFileSync(join(String(paths.dirty), "draft.txt"), "draft\n");
  writeFileSync(join(String(paths.secret), ".env"), "TOKEN=1\n");
  git(root, ["config", "status.showUntrackedFiles", "no"]);
  git(root, ["merge", "--quiet", "--ff-only", "wt/merged"]);
  const head = git(root, ["rev-parse", "wt/squashed"]).trim();
  git(root, ["merge", "--quiet", "--squash", "wt/squashed"]);
  git(root, ["commit", "--quiet", "--message", "squash"]);
  ["wt/dirty", "wt/busy", "wt/secret", "feature/adopted"].forEach((branch) => {
    git(root, ["merge", "--quiet", "--no-edit", branch]);
  });
  const squashed = stageSquashed(sandbox);
  return {
    heads: { ...squashed.heads, ["wt/squashed"]: head },
    paths: { ...paths, ...squashed.paths },
  };
};

/** @param {import("node:test").TestContext} context */
const silenceInfo = (context) =>
  context.mock.method(console, "info", () => {
    /* Keep the test output quiet. */
  });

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

const noPullRequest = "no merged pull request has its tip as head";

/** Why each staged worktree that holds work stays. */
const keepReasons = {
  busy: "dev Node running",
  dirty: "uncommitted changes",
  extended: `feature/extended is not in main (${noPullRequest})`,
  fresh: "no commits yet",
  open: `wt/open is not in main (${noPullRequest})`,
  pristine: "no commits yet",
  secret: "ignored files no build restores: .env",
};

void test("removes only clean, stopped dev worktrees whose work landed", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const { heads, paths } = stageWorktrees(sandbox);
  const running = runningNodeDirectory(sandbox.sandbox);
  const plan = planWorktrees({
    base: "main",
    cwd: root,
    locate: (profile) => (profile.startsWith("dev-busy-") ? running : root),
    pullRequests: merged(heads),
    root,
  });
  assert.deepEqual(reasonsByName(plan.remove), {
    adopted: "feature/adopted is in main",
    merged: "wt/merged is in main",
    resumed: "feature/resumed heads a merged pull request",
    shipped: "feature/shipped heads a merged pull request",
    squashed: "wt/squashed heads a merged pull request",
  });
  assert.deepEqual(reasonsByName(plan.keep), keepReasons);
  assert.equal(existsSync(String(paths.merged)), true, "planning removes none");
});

void test("keeps a fresh worktree that was only fast-forwarded to the base", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const path = create("fresh");
  commitFile(root, "later.txt");
  git(root, ["update-ref", "refs/remotes/origin/main", "main"]);
  git(path, ["merge", "--ff-only", "main"]);
  const plan = planWorktrees({
    base: "origin/main",
    cwd: root,
    locate: () => root,
    pullRequests: merged({}),
    root,
  });
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(reasonsByName(plan.keep), { fresh: "no commits yet" });
});

void test("keeps a fresh worktree whose base expression names a merge", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const { path } = createWorktree({
    base: "main^{/Merge made by|.}",
    environment: { ["MAIA_DEV_TURBO_CACHE"]: join(sandbox, "shared") },
    install: () => {
      /* No dependencies in the fixture. */
    },
    name: "fresh",
    root,
  });
  assert.equal(existsSync(path), true);
  git(root, ["update-ref", "refs/remotes/origin/main", "main"]);
  const plan = planWorktrees({
    base: "origin/main",
    cwd: root,
    locate: () => root,
    pullRequests: merged({}),
    root,
  });
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(reasonsByName(plan.keep), { fresh: "no commits yet" });
});

void test("keeps the worktree you are in, even when its work landed", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const path = create("here");
  commitFile(path, "here.txt");
  git(root, ["merge", "--quiet", "--ff-only", "wt/here"]);
  const plan = planWorktrees({ base: "main", cwd: path, root });
  assert.deepEqual(reasonsByName(plan.keep), { here: "you are in it" });
});

void test("keeps a worktree on the base branch itself", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  commitFile(create("integration", "release"), "release.txt");
  const plan = planWorktrees({ base: "release", cwd: root, root });
  assert.deepEqual(reasonsByName(plan.keep), {
    integration: "on release, the base",
  });
  assert.deepEqual(plan.remove, []);
});

void test("stops when the base names no commit, so nothing counts as landed", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  create("topic");
  assert.throws(
    () => planWorktrees({ base: "origin/main", cwd: root, root }),
    /origin\/main names no commit here/u,
  );
});

/** The branches left once the landed worktrees went: no wt/ branch landed. */
const branchesLeft = [
  "feature/adopted",
  "feature/extended",
  "feature/pristine",
  "feature/resumed",
  "feature/shipped",
];

void test("removes landed worktrees on any branch and deletes only the wt/ branches", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { heads, paths } = stageWorktrees(sandbox);
  git(sandbox.root, ["config", "branch.wt/merged.remote", "origin"]);
  silenceInfo(context);
  runClean(
    { apply: true, base: "main", builds: false },
    sandbox.root,
    merged(heads),
  );
  assert.doesNotMatch(git(sandbox.root, ["config", "--list"]), /wt\/merged/u);
  const present = (/** @type {ReadonlyArray<string>} */ names) =>
    names.filter((name) => existsSync(String(paths[name])));
  assert.deepEqual(present(["adopted", "merged", "resumed", "shipped"]), []);
  const kept = ["extended", "open", "pristine"];
  assert.deepEqual(present(kept), kept);
  assert.deepEqual(
    git(sandbox.root, ["branch", "--format=%(refname:short)"])
      .split("\n")
      .filter((branch) => /^(wt\/merged|wt\/squashed|feature\/)/u.test(branch))
      .toSorted(),
    branchesLeft,
  );
});

/**
 * What arrives in a worktree while GitHub answers (a commit, a commit after
 * leaving the branch, an uncommitted file, an ignored secret) and why dev:clean
 * then keeps it.
 * @type {Readonly<Record<string, Readonly<{ arrive: (path: string) => void; reason: string }>>>}
 */
const arrivals = {
  commit: {
    arrive: (path) => {
      commitFile(path, "late.txt");
    },
    reason: "wt/commit moved since the plan",
  },
  detached: {
    arrive: (path) => {
      git(path, ["checkout", "--quiet", "--detach"]);
      commitFile(path, "late.txt");
    },
    reason: "HEAD left wt/detached since the plan",
  },
  draft: {
    arrive: (path) => {
      writeFileSync(join(path, "draft.txt"), "draft\n");
    },
    reason: "uncommitted changes",
  },
  secret: {
    arrive: (path) => {
      writeFileSync(join(path, ".env"), "TOKEN=1\n");
    },
    reason: "ignored files no build restores: .env",
  },
};

/**
 * @typedef {Readonly<Record<string, Readonly<{ branch: string; head: string }>>>} Tips
 */

/**
 * One worktree with a commit of its own for each arrival, answered by a GitHub
 * lookup for the tips as staged. `arrive` brings an arrival in and records the
 * branch tip and HEAD it leaves; the lookup does it too when `duringPlan`.
 * @param {Sandbox} sandbox @param {boolean} duringPlan
 */
const stageArrivals = ({ create, root }, duringPlan) => {
  const paths = Object.fromEntries(
    Object.keys(arrivals).map((name) => {
      const path = create(name);
      commitFile(path, "work.txt");
      return [name, path];
    }),
  );
  const staged = Object.fromEntries(
    Object.keys(paths).map((name) => [name, rev(root, `wt/${name}`)]),
  );
  /** @type {Record<string, Tips[string]>} */
  const left = {};
  /** @param {string} name */
  const arrive = (name) => {
    const path = String(paths[name]);
    arrivals[name]?.arrive(path);
    left[name] = { branch: rev(root, `wt/${name}`), head: rev(path, "HEAD") };
  };
  /** @type {import("./clean.mjs").PullRequestLookup} */
  const lookup = (branch) => {
    const name = branch.replace("wt/", "");
    if (duringPlan) arrive(name);
    return { heads: [String(staged[name])] };
  };
  return { arrive, left, lookup, paths };
};

/** @typedef {{ mock: { calls: ReadonlyArray<{ arguments: ReadonlyArray<unknown> }> } }} Spy */

/** The lines dev:clean printed about worktrees it kept. @param {Spy} info */
const keptLines = (info) =>
  info.mock.calls
    .map(({ arguments: [line] }) => String(line))
    .filter((line) => line.startsWith("  kept "));

/**
 * Checks that dev:clean kept each arrival with its reason: the worktree stays,
 * its branch and HEAD sit where the arrival left them, and the draft and the
 * secret keep their contents.
 * @param {Readonly<{ info: Spy; left: Tips; paths: Readonly<Record<string, string>>; root: string }>} input
 */
const assertArrivalsKept = ({ info, left, paths, root }) => {
  assert.deepEqual(
    keptLines(info).toSorted(),
    Object.entries(arrivals)
      .map(([name, { reason }]) => `  kept ${String(paths[name])}: ${reason}`)
      .toSorted(),
  );
  Object.values(paths).forEach((path) => {
    assert.equal(existsSync(path), true, `${path} stays`);
  });
  const now = Object.entries(paths).map(([name, path]) => [
    name,
    { branch: rev(root, `wt/${name}`), head: rev(path, "HEAD") },
  ]);
  assert.deepEqual(Object.fromEntries(now), left);
  const [draft, secret] = [String(paths.draft), String(paths.secret)];
  assert.equal(readFileSync(join(draft, "draft.txt"), "utf8"), "draft\n");
  assert.equal(readFileSync(join(secret, ".env"), "utf8"), "TOKEN=1\n");
};

void test("keeps a worktree that gained work after the plan approved it, and exits 0", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const { left, lookup, paths } = stageArrivals(sandbox, true);
  const info = silenceInfo(context);
  const errors = context.mock.method(console, "error", () => {
    /* Counted below: a kept worktree is no failure. */
  });
  runClean({ apply: true, base: "main", builds: false }, root, lookup);
  assert.equal(errors.mock.callCount(), 0);
  assert.equal(process.exitCode ?? 0, 0, "a worktree that stays is no failure");
  assertArrivalsKept({ info, left, paths, root });
});

void test("the removal rechecks the approval under its lock, and keeps a worktree that gained work", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const { arrive, left, lookup, paths } = stageArrivals(sandbox, false);
  const plan = planWorktrees({
    base: "main",
    cwd: root,
    pullRequests: lookup,
    root,
  });
  assert.equal(plan.remove.length, Object.keys(arrivals).length);
  const info = silenceInfo(context);
  plan.remove.forEach((verdict) => {
    removeFinished({
      remove: (options) => {
        arrive(options.name);
        return removeWorktree(options);
      },
      root,
      verdict,
    });
  });
  assertArrivalsKept({ info, left, paths, root });
});

void test("a removal Git refuses is a failure of that worktree, and exits 1", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
    process.exitCode = 0;
  });
  const path = create("locked");
  commitFile(path, "work.txt");
  const head = git(root, ["rev-parse", "wt/locked"]).trim();
  silenceInfo(context);
  const errors = context.mock.method(console, "error", () => {
    /* Read below. */
  });
  runClean({ apply: true, base: "main", builds: false }, root, () => {
    git(root, ["worktree", "lock", path]);
    return { heads: [head] };
  });
  assert.equal(existsSync(path), true);
  assert.match(
    String(errors.mock.calls[0]?.arguments[0]),
    /could not finish .*locked/u,
  );
  assert.equal(process.exitCode, 1);
});

void test("deletes a branch at its tip with its config section, and keeps one that moved on", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const tip = git(root, ["rev-parse", "HEAD"]).trim();
  const later = git(root, ["commit-tree", "HEAD^{tree}", "-p", tip, "-m", "x"]);
  ["done", "moved", "plain"].forEach((name) => {
    git(root, ["branch", `wt/${name}`]);
  });
  ["done", "moved", "plain.topic"].forEach((name) => {
    git(root, ["config", `branch.wt/${name}.remote`, "origin"]);
  });
  git(root, ["update-ref", "refs/heads/wt/moved", later.trim()]);
  assert.equal(deleteBranchAt(root, "wt/done", tip), undefined);
  assert.equal(deleteBranchAt(root, "wt/plain", tip), undefined, "no section");
  assert.match(
    git(root, ["config", "--list"]),
    /branch\.wt\/plain\.topic\.remote/u,
  );
  assert.match(deleteBranchAt(root, "wt/moved", tip) ?? "", /wt\/moved/u);
  assert.equal(
    git(root, ["branch", "--format=%(refname:short)", "--list", "wt/*"]),
    "wt/moved\n",
  );
  assert.match(git(root, ["config", "--list"]), /branch\.wt\/moved\.remote/u);
  assert.doesNotMatch(git(root, ["config", "--list"]), /wt\/done/u);
});

void test("says so when the config section of a deleted branch cannot go", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  git(root, ["branch", "wt/stuck"]);
  git(root, ["config", "branch.wt/stuck.remote", "origin"]);
  writeFileSync(join(root, ".git", "config.lock"), "");
  assert.throws(
    () =>
      deleteBranchAt(root, "wt/stuck", git(root, ["rev-parse", "HEAD"]).trim()),
    /wt\/stuck.*config/su,
  );
});

/** @param {string} root @param {string} temporary */
const twoNodeLab = (root, temporary) =>
  planLab({ count: 2, root, tmpdir: temporary });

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

/** What `pnpm dev:web` and Next leave in a worktree, all under an ignore rule. */
const webLeftovers = [
  [".maia", "dev", "web.json"],
  [".maia", "dev", "web.log"],
  ["apps", "web", ".next", "BUILD_ID"],
  ["apps", "web", ".next-dev", "dev", "trace"],
  ["apps", "web", "next-env.d.ts"],
];

/**
 * A worktree whose work landed in main and that ran the web app.
 * @param {import("node:test").TestContext} context
 */
const stageWebWorktree = (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const path = sandbox.create("web");
  commitFile(path, "web.txt");
  git(root, ["merge", "--quiet", "--ff-only", "wt/web"]);
  webLeftovers.forEach((segments) => {
    mkdirSync(join(path, ...segments.slice(0, -1)), { recursive: true });
    writeFileSync(join(path, ...segments), "generated\n");
  });
  /** @param {(path: string) => boolean} [webRunning] */
  const plan = (webRunning) =>
    planWorktrees({
      base: "main",
      cwd: root,
      locate: () => join(sandbox.sandbox, "stopped"),
      root,
      ...(webRunning === undefined ? {} : { webRunning }),
    });
  return { path, plan };
};

void test("keeps a landed worktree while its dev web app runs", (context) => {
  const { path, plan } = stageWebWorktree(context);
  const busy = plan((candidate) => candidate === path);
  assert.deepEqual(reasonsByName(busy.keep), { web: "dev web app running" });
  assert.deepEqual(reasonsByName(busy.remove), {});
});

void test("removes a landed worktree whose dev web app stopped, and counts its web state and Next output as rebuildable", (context) => {
  const { path, plan } = stageWebWorktree(context);
  const idle = plan(() => false);
  assert.deepEqual(reasonsByName(idle.keep), {});
  assert.deepEqual(reasonsByName(idle.remove), { web: "wt/web is in main" });
  assert.deepEqual(
    new Set(buildOutputs(path).map((output) => output.slice(path.length + 1))),
    new Set([
      join("apps", "web", ".next"),
      join("apps", "web", ".next-dev"),
      join("apps", "web", "next-env.d.ts"),
    ]),
    "--builds removes the Next output, never the web state",
  );
});

void test("a record of a web server whose process is gone does not keep a worktree", (context) => {
  const { path, plan } = stageWebWorktree(context);
  writeFileSync(
    join(path, ".maia", "dev", "web.json"),
    JSON.stringify({
      pid: 2_147_483_646,
      port: 20_002,
      schemaVersion: 1,
      started: "Mon Jan  1 00:00:00 2001",
    }),
  );
  assert.deepEqual(reasonsByName(plan().remove), { web: "wt/web is in main" });
});

void test("keeps a landed worktree whose lab record fails to parse", (context) => {
  const { path, plan } = stageLabbed(context);
  writeFileSync(join(path, ".cache", "dev", "lab", "lab.json"), "not json");
  assert.deepEqual(reasonsByName(plan().keep), {
    labbed: "lab Node record unknown",
  });
});

/**
 * Plans the repository's worktrees against main with no merged pull request,
 * and returns the reason each stays.
 * @param {string} root
 */
const keptWithoutPullRequests = (root) => {
  const plan = planWorktrees({
    base: "main",
    cwd: root,
    pullRequests: merged({}),
    root,
  });
  assert.deepEqual(plan.remove, []);
  return reasonsByName(plan.keep);
};

void test("a squash, an empty commit and a revert in other words is not a landing", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  commitFile(create("undone"), "undone.txt");
  git(root, ["merge", "--quiet", "--squash", "wt/undone"]);
  git(root, ["commit", "--quiet", "--message", "squash"]);
  git(root, ["commit", "--quiet", "--allow-empty", "--message", "nothing"]);
  git(root, ["revert", "--no-commit", "HEAD~1"]);
  git(root, ["commit", "--quiet", "--message", "take it back"]);
  assert.deepEqual(Object.keys(keptWithoutPullRequests(root)), ["undone"]);
});

void test("a branch with no net change is not a landing", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  git(create("empty"), [
    "commit",
    "--quiet",
    "--allow-empty",
    "--message",
    "-",
  ]);
  const undone = create("undone");
  commitFile(undone, "undone.txt");
  git(undone, ["revert", "--no-edit", "HEAD"]);
  git(root, ["commit", "--quiet", "--allow-empty", "--message", "main moves"]);
  assert.deepEqual(keptWithoutPullRequests(root), {
    empty: `wt/empty is not in main (${noPullRequest})`,
    undone: `wt/undone is not in main (${noPullRequest})`,
  });
});

void test("commits that cancel each other after the squash keep the worktree", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const path = create("cancel");
  commitFile(path, "cancel.txt");
  const head = git(root, ["rev-parse", "wt/cancel"]).trim();
  git(root, ["merge", "--quiet", "--squash", "wt/cancel"]);
  git(root, ["commit", "--quiet", "--message", "squash"]);
  commitFile(path, "later.txt");
  git(path, ["revert", "--no-edit", "HEAD"]);
  const plan = planWorktrees({
    base: "main",
    cwd: root,
    pullRequests: merged({ ["wt/cancel"]: head }),
    root,
  });
  assert.deepEqual(plan.remove, []);
  assert.match(reasonsByName(plan.keep).cancel ?? "", /is not in main/u);
});

void test("a tag named like the branch cannot stand in for it", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const path = create("topic");
  commitFile(path, "topic.txt");
  git(root, ["tag", "wt/topic", "main"]);
  silenceInfo(context);
  runClean({ apply: true, base: "main", builds: false }, root, merged({}));
  assert.equal(existsSync(path), true, "the worktree stays");
  assert.equal(
    git(root, [
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads/wt/topic",
    ]).trim(),
    "refs/heads/wt/topic",
    "the branch stays",
  );
});

void test("a local branch named like the remote base cannot stand in for it", (context) => {
  const { create, root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  git(root, ["update-ref", "refs/remotes/origin/main", "main"]);
  commitFile(create("topic"), "topic.txt");
  git(root, ["branch", "origin/main", "wt/topic"]);
  const plan = planWorktrees({
    base: "origin/main",
    cwd: root,
    pullRequests: merged({}),
    root,
  });
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(reasonsByName(plan.keep), {
    topic: `wt/topic is not in origin/main (${noPullRequest})`,
  });
});

/**
 * A directory that holds a `gh` printing `stdout` and `stderr` and exiting
 * with `status`, and `arguments` once it ran. The directory also serves as
 * the whole PATH.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ status?: number; stderr?: string; stdout?: string }>} output
 */
const stubGh = (context, { status = 0, stderr = "", stdout = "" }) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-gh-"));
  context.after(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  writeFileSync(
    join(directory, "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${directory}/arguments'\nprintf '%s' '${stdout}'\nprintf '%s\\n' '${stderr}' >&2\nexit ${String(status)}\n`,
    { mode: 0o755 },
  );
  return directory;
};

/** @param {string} root @param {string} path @param {string} [base] */
const askGitHub = (root, path, base = "origin/main") =>
  mergedPullRequests({
    base,
    branch: "feature/x",
    environment: { ["PATH"]: path },
    root,
  });

/** What askGitHub makes `gh` run for feature/x into origin/main of vllnt/maia. */
const ghArguments = [
  "pr",
  "list",
  "--repo",
  "vllnt/maia",
  "--base",
  "main",
  "--head",
  "feature/x",
  "--state",
  "merged",
  "--limit",
  "100",
  "--json",
  "headRefOid",
];

/** The arguments the stub `gh` of `directory` ran with. @param {string} directory */
const ranWith = (directory) =>
  readFileSync(join(directory, "arguments"), "utf8").trim().split("\n");

void test("asks GitHub for the merged pull requests of a branch into the base", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  git(root, ["remote", "add", "origin", "git@github.com:vllnt/maia.git"]);
  const directory = stubGh(context, {
    stdout: '[{"headRefOid":"aaa"},{"headRefOid":"bbb"}]',
  });
  assert.deepEqual(askGitHub(root, directory), { heads: ["aaa", "bbb"] });
  assert.deepEqual(ranWith(directory), ghArguments);
});

void test("says why GitHub could not tell", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  assert.equal(askGitHub(root, tmpdir()).problem, "origin is not on GitHub");
  git(root, ["remote", "add", "origin", "https://github.com/vllnt/maia.git"]);
  const problems = [
    [join(sandbox, "empty"), "gh is not installed"],
    [
      stubGh(context, { status: 4, stderr: "log in first" }),
      "gh failed: log in first",
    ],
    [stubGh(context, { stdout: "not json" }), "gh printed unreadable output"],
    [stubGh(context, { stdout: '{"a":1}' }), "gh printed unreadable output"],
  ];
  mkdirSync(join(sandbox, "empty"));
  assert.deepEqual(
    problems.map(([path]) => askGitHub(root, String(path))),
    problems.map(([, problem]) => ({ heads: [], problem })),
  );
});

void test("reads no GitHub repository from an origin on another host", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  [
    "/srv/git/maia.git",
    "/srv/github.com/vllnt/maia.git",
    "https://notgithub.com/vllnt/maia.git",
    "https://example.org?@github.com/vllnt/maia.git",
    "https://example.org#@github.com/vllnt/maia.git",
    "https://github.com/vllnt/maia.git?x=1",
  ].forEach((url) => {
    git(root, ["config", "remote.origin.url", url]);
    assert.equal(askGitHub(root, tmpdir()).problem, "origin is not on GitHub");
  });
});

void test("reads the repository from each GitHub origin form", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const directory = stubGh(context, { stdout: '[{"headRefOid":"aaa"}]' });
  [
    "git@github.com:vllnt/maia.git",
    "ssh://git@github.com/vllnt/maia.git",
    "https://github.com/vllnt/maia",
  ].forEach((url) => {
    git(root, ["config", "remote.origin.url", url]);
    assert.deepEqual(askGitHub(root, directory), { heads: ["aaa"] });
    assert.deepEqual(ranWith(directory), ghArguments, url);
  });
});

void test("asks GitHub nothing for a local base, which a merged pull request does not reach", (context) => {
  const { root, sandbox } = createSandbox();
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  git(root, ["remote", "add", "origin", "git@github.com:vllnt/maia.git"]);
  const directory = stubGh(context, { stdout: '[{"headRefOid":"aaa"}]' });
  assert.deepEqual(askGitHub(root, directory, "main"), {
    heads: [],
    problem: "a local base cannot show what GitHub merged; use origin/<branch>",
  });
  assert.equal(existsSync(join(directory, "arguments")), false, "gh never ran");
});

/** Ignored files a checkout holds: outputs, dependencies, a cache, a secret. @param {string} root */
const writeIgnoredFiles = (root) => {
  writeFileSync(
    join(root, ".gitignore"),
    ".cache/\n.env\nnode_modules/\ndist/\n.expo/\n*.tsbuildinfo\ntarget/\n",
  );
  [
    "dist",
    "apps/client/.expo",
    "apps/desktop/src-tauri/target",
    "node_modules/pkg/dist",
    "apps/client/node_modules/dist",
    ".cache/dev/maia-home",
  ].forEach((path) => {
    mkdirSync(join(root, path), { recursive: true });
    writeFileSync(join(root, path, "file"), "x\n");
  });
  writeFileSync(join(root, ".env"), "SECRET=1\n");
  writeFileSync(join(root, "apps", "client", "tsconfig.tsbuildinfo"), "{}\n");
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
      "apps/client/.expo",
      "apps/client/tsconfig.tsbuildinfo",
      "apps/desktop/src-tauri/target",
      "dist",
    ],
  );
});

/**
 * A worktree another tool made, with one commit on its branch, an install and
 * a build: no isolation record, so `pnpm dev:worktree` never knew it.
 * @param {Sandbox} sandbox @param {string} name
 */
const addToolWorktree = ({ root, sandbox }, name) => {
  const path = join(sandbox, name);
  git(root, ["worktree", "add", "--quiet", "-b", `tool/${name}`, path]);
  commitFile(path, `${name}.txt`);
  [
    "node_modules/pkg",
    "apps/web/node_modules",
    "apps/web/.next",
    ".cache/turbo",
  ].forEach((directory) => {
    mkdirSync(join(path, directory), { recursive: true });
    writeFileSync(join(path, directory, "file"), "x\n");
  });
  return path;
};

/** @param {string} path @param {ReadonlyArray<string>} names */
const present = (path, names) =>
  names.filter((name) => existsSync(join(path, name)));

const restorable = ["node_modules", "apps/web/node_modules", "apps/web/.next"];

/**
 * Three tool-made worktrees: one merged into main, one whose squash GitHub
 * merged, one still open.
 * @param {Sandbox} sandbox
 */
const stageToolWorktrees = (sandbox) => {
  const { root } = sandbox;
  const landed = addToolWorktree(sandbox, "landed");
  const squashed = addToolWorktree(sandbox, "squashed");
  const open = addToolWorktree(sandbox, "open");
  git(root, ["merge", "--quiet", "--ff-only", "tool/landed"]);
  const heads = { ["tool/squashed"]: rev(root, "tool/squashed") };
  return { landed, lookup: merged(heads), open, squashed };
};

void test("plans to strip the tool-made worktrees whose work landed", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const { landed, lookup, squashed } = stageToolWorktrees(sandbox);
  const pullRequests = lookup;
  const strips = planStrips({ base: "main", cwd: root, pullRequests, root });
  /** @param {string} path */
  const stripped = (path) =>
    restorable.map((name) => join(path, name)).toSorted();
  assert.deepEqual(
    strips.map(({ entry, paths, reason }) => [entry.path, paths, reason]),
    [
      [landed, stripped(landed), "tool/landed is in main"],
      [
        squashed,
        stripped(squashed),
        "tool/squashed heads a merged pull request",
      ],
    ],
  );
  assert.deepEqual(present(landed, restorable), restorable, "a plan keeps all");
});

void test("strips, and never removes, a landed worktree its first Maia command adopted", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const { landed, lookup } = stageToolWorktrees(sandbox);
  assert.equal(ensureIsolation(landed)?.adopted, true);
  const judged = { base: "main", cwd: root, pullRequests: lookup, root };
  assert.deepEqual(planWorktrees(judged), { keep: [], remove: [] });
  assert.equal(
    planStrips(judged).some(({ entry }) => entry.path === landed),
    true,
  );
});

/** The folders of a profile's dev Node data below `anchor`. @param {string} anchor */
const profileFolders = (anchor) => ({
  anchors: { runtime: anchor, state: anchor },
  hash: "0123456789abcdef",
  observability: join(anchor, "observability", "0123456789abcdef"),
  runtime: join(anchor, "runtime", "0123456789abcdef"),
  state: join(anchor, "state", "0123456789abcdef"),
});

void test("deletes the dev Node data of a profile whose worktree another tool removed", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root, sandbox: anchor } = sandbox;
  const path = addToolWorktree(sandbox, "gone");
  const profile = String(ensureIsolation(path)?.profile);
  assert.deepEqual(orphanProfiles(root), []);
  git(root, ["worktree", "remove", "--force", path]);
  assert.deepEqual(orphanProfiles(root), [profile]);
  const directories = profileFolders(anchor);
  mkdirSync(directories.state, { recursive: true });
  mkdirSync(directories.runtime, { recursive: true });
  writeFileSync(join(directories.runtime, "instance.lock"), "");
  silenceInfo(context);
  removeOrphans(root, [profile], () => directories);
  assert.equal(existsSync(directories.state), true, "its Node may run");
  rmSync(join(directories.runtime, "instance.lock"));
  const descriptor = join(directories.runtime, "connection.json");
  writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
  removeOrphans(root, [profile], () => directories);
  assert.deepEqual(orphanProfiles(root), [profile], "its Node runs");
  rmSync(descriptor);
  removeOrphans(root, [profile], () => directories);
  assert.equal(existsSync(directories.state), false);
  assert.deepEqual(orphanProfiles(root), []);
});

void test("keeps a removed worktree's dev Node data while its Node holds the lock in the user's runtime folder", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root, sandbox: anchor } = sandbox;
  const path = addToolWorktree(sandbox, "held");
  const profile = String(ensureIsolation(path)?.profile);
  git(root, ["worktree", "remove", "--force", path]);
  context.mock.method(userRuntime, "anchor", () => anchor);
  const { runtime } = developmentDirectories(profile);
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, "instance.lock"), "");
  silenceInfo(context);
  removeOrphans(root, [profile]);
  assert.deepEqual(orphanProfiles(root), [profile], "its Node may run");
});

void test("strips a landed worktree another tool made and keeps its checkout", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const { landed, lookup, open } = stageToolWorktrees(sandbox);
  silenceInfo(context);
  runClean({ apply: true, base: "main", builds: false }, root, lookup);
  assert.deepEqual(present(landed, restorable), []);
  assert.deepEqual(
    present(landed, ["landed.txt", ".cache/turbo/file", ".git"]),
    ["landed.txt", ".cache/turbo/file", ".git"],
    "the checkout and its cache stay",
  );
  assert.equal(rev(root, "tool/landed"), rev(landed, "HEAD"));
  assert.deepEqual(present(open, restorable), restorable);
  assert.deepEqual(present(root, [".git"]), [".git"]);
});

void test("keeps the dependencies of a tool-made worktree that holds work or runs", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const names = ["dirty", "secret", "serving", "detached", "inside"];
  const paths = Object.fromEntries(
    names.map((name) => [name, addToolWorktree(sandbox, name)]),
  );
  names.forEach((name) => {
    git(root, ["merge", "--quiet", "--no-edit", `tool/${name}`]);
  });
  writeFileSync(join(String(paths.dirty), "draft.txt"), "draft\n");
  writeFileSync(join(String(paths.secret), ".env"), "TOKEN=1\n");
  git(String(paths.detached), ["switch", "--quiet", "--detach"]);
  mkdirSync(join(root, "node_modules"));
  const strips = planStrips({
    base: "main",
    cwd: String(paths.inside),
    pullRequests: merged({}),
    root,
    webRunning: (path) => path === paths.serving,
  });
  assert.deepEqual(strips, []);
});

void test("keeps a tool-made worktree that gained work after the plan", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const landed = addToolWorktree(sandbox, "landed");
  git(root, ["merge", "--quiet", "--ff-only", "tool/landed"]);
  const [verdict] = planStrips({
    base: "main",
    cwd: root,
    pullRequests: merged({}),
    root,
  });
  assert.ok(verdict);
  writeFileSync(join(landed, "draft.txt"), "draft\n");
  const info = silenceInfo(context);
  stripFinished(root, verdict);
  assert.deepEqual(present(landed, restorable), restorable);
  assert.match(
    String(info.mock.calls.at(-1)?.arguments[0]),
    /kept .*landed: uncommitted changes/u,
  );
});

void test("keeps a tool-made worktree whose dev web app started after the plan", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const landed = addToolWorktree(sandbox, "landed");
  git(root, ["merge", "--quiet", "--ff-only", "tool/landed"]);
  const [verdict] = planStrips({
    base: "main",
    cwd: root,
    pullRequests: merged({}),
    root,
  });
  assert.ok(verdict);
  const info = silenceInfo(context);
  stripFinished(root, verdict, { webRunning: (path) => path === landed });
  assert.deepEqual(present(landed, restorable), restorable);
  assert.match(
    String(info.mock.calls.at(-1)?.arguments[0]),
    /kept .*landed: dev web app running/u,
  );
});

/**
 * Deletes a path as the strip does, but throws for any path under `failing`.
 * @param {string} failing
 */
const removeFailingUnder = (failing) => (/** @type {string} */ path) => {
  if (path.startsWith(failing)) throw new Error("planted removal failure");
  rmSync(path, { force: true, recursive: true });
};

void test("a strip that fails is a failure of that worktree, and the others still go", (context) => {
  const sandbox = createSandbox();
  context.after(() => {
    rmSync(sandbox.sandbox, { force: true, recursive: true });
  });
  const { root } = sandbox;
  const { landed, lookup, squashed } = stageToolWorktrees(sandbox);
  const strips = planStrips({
    base: "main",
    cwd: root,
    pullRequests: lookup,
    root,
  });
  silenceInfo(context);
  const errors = context.mock.method(console, "error", () => {
    /* Read below. */
  });
  const remove = removeFailingUnder(landed);
  assert.equal(stripLanded(root, strips, { remove }), false);
  assert.deepEqual(present(landed, restorable), restorable);
  assert.deepEqual(
    present(squashed, restorable),
    [],
    "the next strip still ran",
  );
  assert.match(
    String(errors.mock.calls[0]?.arguments[0]),
    /kept .*landed: planted removal failure/u,
  );
});
