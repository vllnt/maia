import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";
import { runGate } from "../quality/check-changed.mjs";
import { runStamped } from "../quality/gate-stamp.mjs";
import { changeGrowth, growthVerdict } from "../quality/growth.mjs";
import {
  historyRootFile,
  historyRootFix,
  prePublicCarry,
} from "../quality/history-root.mjs";
import { checkChange as checkSize } from "../quality/size-gate/size-gate.mjs";

import {
  checkSignatures,
  describeStamps,
  gateNeeded,
  genericityStep,
  parseRefUpdates,
  passedStamps,
  prePushOutcome,
  publicDataStep,
  pushedSince,
  pushesCommits,
  quickChecksArguments,
  quickChecksCommand,
  scanPush,
  trailersStep,
  unlocatedEnvironment,
} from "./pre-push.mjs";

const zero = "0".repeat(40);
const commit = "a".repeat(40);

void test("parses the ref updates Git passes on standard input", () => {
  assert.deepEqual(
    parseRefUpdates(
      `refs/heads/main ${commit} refs/heads/main ${zero}\n\nincomplete line\n`,
    ),
    [
      {
        localRef: "refs/heads/main",
        localSha: commit,
        remoteRef: "refs/heads/main",
        remoteSha: zero,
      },
    ],
  );
});

void test("checks a push that sends a branch or a tag, not a deletion", () => {
  const branch = {
    localRef: "HEAD",
    localSha: commit,
    remoteRef: "refs/heads/x",
  };
  const deletion = {
    localRef: "(delete)",
    localSha: zero,
    remoteRef: "refs/heads/x",
  };
  const tag = {
    localRef: "refs/tags/v1",
    localSha: commit,
    remoteRef: "refs/tags/v1",
  };
  assert.equal(pushesCommits([branch]), true);
  assert.equal(pushesCommits([deletion, branch]), true);
  assert.equal(pushesCommits([deletion, tag]), true, "a tag can carry commits");
  assert.equal(pushesCommits([deletion]), false);
  assert.equal(pushesCommits([]), false);
});

void test("runs the gate when Git's input cannot be read", () => {
  assert.equal(gateNeeded(new Error("EAGAIN")), true);
  assert.equal(gateNeeded(""), false);
  assert.equal(gateNeeded(`(delete) ${zero} refs/heads/x ${commit}\n`), false);
  assert.equal(gateNeeded(`HEAD ${commit} refs/heads/x ${zero}\n`), true);
  assert.equal(
    gateNeeded(`refs/tags/v1 ${commit} refs/tags/v1 ${zero}\n`),
    true,
  );
});

void test("keeps Git's repository locators away from the gate", () => {
  assert.deepEqual(
    unlocatedEnvironment({
      ["GIT_DIR"]: "/repo/.git",
      ["GIT_INDEX_FILE"]: "/repo/.git/index",
      ["GIT_WORK_TREE"]: "/repo",
      ["HOME"]: "/home/user",
      ["PATH"]: "/usr/bin",
    }),
    { ["HOME"]: "/home/user", ["PATH"]: "/usr/bin" },
  );
});

/** @param {string} root */
const writeWorkspaceManifests = (root) => {
  copyFileSync(join(repositoryRoot, "turbo.json"), join(root, "turbo.json"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "fixture",
      packageManager: "pnpm@11.20.0",
      private: true,
    }),
  );
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );
};

/**
 * A fixture repository with commits `first` and `second` on its branch, and
 * `other` on a branch from the initial commit. The initial commit holds this
 * repository's turbo.json, whose variables a stamp binds.
 * @param {import("node:test").TestContext} context
 */
const pushRepository = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-pre-push-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root }).trim();
  const commitFile = (/** @type {string} */ name) => {
    writeFileSync(join(root, name), `${name}\n`);
    git(["add", name]);
    git(["commit", "--quiet", "--message", name]);
    return git(["rev-parse", "HEAD"]);
  };
  writeWorkspaceManifests(root);
  git(["add", "turbo.json", "package.json", "pnpm-workspace.yaml"]);
  const initial = commitFile("initial");
  git(["switch", "--quiet", "--create", "other"]);
  const other = commitFile("other");
  git(["switch", "--quiet", "-"]);
  const first = commitFile("first");
  return { first, initial, other, root, second: commitFile("second") };
};

/** One pushed branch, as Git describes it. @param {string} local @param {string} remote */
const update = (local, remote) => `HEAD ${local} refs/heads/x ${remote}\n`;

void test("narrows the gate to a push that fast-forwards one branch from HEAD", (context) => {
  const { first, initial, other, root, second } = pushRepository(context);
  const since = (/** @type {string} */ input) =>
    pushedSince(parseRefUpdates(input), root);
  assert.equal(since(update(second, first)), first);
  assert.equal(since(update(second, zero)), undefined, "a new branch");
  assert.equal(since(update(second, other)), undefined, "a force push");
  assert.equal(since(update(first, initial)), undefined, "not HEAD");
  assert.equal(since(update(second, commit)), undefined, "an unknown commit");
  assert.equal(
    since(`refs/tags/v1 ${second} refs/tags/v1 ${first}\n`),
    undefined,
    "a retagged tag, which no branch push qualified",
  );
  assert.equal(
    since(update(second, first) + `HEAD ${second} refs/heads/y ${first}\n`),
    undefined,
    "two branches",
  );
});

/** @param {string} name */
const person = (name) =>
  `${name} <tooling-test@example.invalid> 1790000000 +0000`;

/** The header block of a signed commit; the bytes are not a real signature. */
const fakeSignature = [
  "gpgsig -----BEGIN SSH SIGNATURE-----",
  " ZmFrZSBzaWduYXR1cmU=",
  " -----END SSH SIGNATURE-----",
];

/**
 * Writes commit objects by hand into a fixture repository: `signed` ones
 * carry a `gpgsig` header, `unsigned` ones do not, and `lookalike` ones do not
 * either but name a person `gpgsig` as their author. Each takes a message and
 * an optional parent and returns the commit's id.
 * @param {string} root
 */
const commitWriter = (root) => {
  /** @param {ReadonlyArray<string>} arguments_ @param {string} input */
  const git = (arguments_, input) =>
    runIsolatedGit({ arguments: arguments_, cwd: root, input }).trim();
  const tree = git(["mktree"], "");
  /** @param {Readonly<{ isSigned: boolean; message: string; name: string; parent?: string }>} commit */
  const write = ({ isSigned, message, name, parent }) =>
    git(
      ["hash-object", "-w", "-t", "commit", "--stdin"],
      [
        `tree ${tree}`,
        ...(parent === undefined ? [] : [`parent ${parent}`]),
        `author ${person(name)}`,
        `committer ${person(name)}`,
        ...(isSigned ? fakeSignature : []),
        "",
        message,
        "",
      ].join("\n"),
    );
  /** @param {string} message @param {string} [parent] */
  const signed = (message, parent) =>
    write({ isSigned: true, message, name: "Tooling", parent });
  /** @param {string} message @param {string} [parent] */
  const unsigned = (message, parent) =>
    write({ isSigned: false, message, name: "Tooling", parent });
  /** @param {string} message @param {string} [parent] */
  const lookalike = (message, parent) =>
    write({ isSigned: false, message, name: "gpgsig", parent });
  return { lookalike, signed, unsigned };
};

/**
 * A fixture repository with this history, oldest first: `legacy` (unsigned),
 * `signedChange`, `unsignedChange`, `imitation` (unsigned, with a message
 * line that imitates a signature header) and `tip` (signed).
 * @param {import("node:test").TestContext} context
 */
const signedRepository = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-pre-push-sig-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  const { lookalike, signed, unsigned } = commitWriter(root);
  const legacy = unsigned("legacy");
  const signedChange = signed("signed change", legacy);
  const unsignedChange = unsigned("unsigned change", signedChange);
  const imitation = unsigned(
    "imitation\n\ngpgsig -----BEGIN SSH SIGNATURE-----",
    unsignedChange,
  );
  const tip = signed("signed tip", imitation);
  return {
    imitation,
    legacy,
    lookalike,
    root,
    signedChange,
    tip,
    unsigned,
    unsignedChange,
  };
};

/**
 * Records a remote-tracking branch, as a fetch does.
 * @param {string} root @param {string} name @param {string} sha
 */
const track = (root, name, sha) => {
  runIsolatedGit({
    arguments: ["update-ref", `refs/remotes/${name}`, sha],
    cwd: root,
  });
};

/** @param {ReadonlyArray<{ subject: string }>} commits */
const subjects = (commits) => commits.map(({ subject }) => subject);

/**
 * The unsigned commits' subjects for a push to `origin`.
 * @param {string} root @param {string} input
 */
const flagged = (root, input) =>
  subjects(
    scanPush(parseRefUpdates(input), { remote: "origin", root }).unsigned,
  );

void test("flags an unsigned commit and passes a signed one", (context) => {
  const { legacy, root, signedChange, unsignedChange } =
    signedRepository(context);
  const scan = (/** @type {string} */ local) =>
    scanPush(parseRefUpdates(update(local, legacy)), {
      remote: "origin",
      root,
    }).unsigned;
  assert.deepEqual(scan(signedChange), []);
  assert.deepEqual(scan(unsignedChange), [
    { sha: unsignedChange, subject: "unsigned change" },
  ]);
});

void test("does not take a commit message for a signature header", (context) => {
  const { imitation, legacy, root } = signedRepository(context);
  assert.deepEqual(flagged(root, update(imitation, legacy)), [
    "imitation",
    "unsigned change",
  ]);
});

void test("does not take a name for a signature header", (context) => {
  const { lookalike, root, tip } = signedRepository(context);
  const named = lookalike("written by gpgsig", tip);
  assert.deepEqual(flagged(root, update(named, tip)), ["written by gpgsig"]);
});

void test("judges an update by its whole range, whatever other branches reach", (context) => {
  const { legacy, root, tip, unsignedChange } = signedRepository(context);
  track(root, "origin/other", unsignedChange);
  assert.deepEqual(
    flagged(root, update(tip, legacy)),
    ["imitation", "unsigned change"],
    "a branch that already reaches an unsigned commit does not excuse it",
  );
  assert.deepEqual(flagged(root, update(tip, unsignedChange)), ["imitation"]);
});

void test("judges a new branch by the destination remote's branches", (context) => {
  const { legacy, root, tip } = signedRepository(context);
  /** @param {string} [remote] */
  const created = (remote) =>
    scanPush(parseRefUpdates(update(tip, zero)), { remote, root });
  track(root, "origin/main", legacy);
  track(root, "upstream/main", tip);
  assert.deepEqual(subjects(created("origin").unsigned), [
    "imitation",
    "unsigned change",
  ]);
  assert.deepEqual(created("upstream").unsigned, []);
  [created("fork"), created()].forEach(({ notChecked, unsigned }) => {
    assert.equal(notChecked.length, 1, "no tracking branches, no range");
    assert.deepEqual(unsigned, []);
  });
});

void test("does not check a range it cannot tell", (context) => {
  const { root, tip } = signedRepository(context);
  const input = update(tip, commit);
  const context_ = { remote: "origin", root };
  const { notChecked, unsigned } = scanPush(parseRefUpdates(input), context_);
  assert.deepEqual(unsigned, []);
  assert.match(notChecked.join(" "), /^refs\/heads\/x: .*lacks .*aaaaaaaa/u);
  const outcome = checkSignatures(parseRefUpdates(input), context_);
  assert.deepEqual(outcome.problems, []);
  assert.match(outcome.notes.join(" "), /not checked, GitHub still enforces/u);
});

void test("reads a bounded number of commits and lists each once", (context) => {
  const { legacy, root, tip } = signedRepository(context);
  const input = update(tip, legacy);
  const scan = (/** @type {number} */ limit) =>
    scanPush(parseRefUpdates(input), { limit, remote: "origin", root });
  assert.equal(scan(4).unsigned.length, 2, "four new commits fit a bound of 4");
  assert.deepEqual(scan(3), {
    notChecked: ["refs/heads/x: more than 3 new commits"],
    records: [],
    unsigned: [],
  });
  const twice = input + `HEAD ${tip} refs/heads/y ${legacy}\n`;
  assert.deepEqual(flagged(root, twice), ["imitation", "unsigned change"]);
});

void test("does not check new commits that overflow the read buffer", (context) => {
  const { legacy, root, tip } = signedRepository(context);
  const scan = scanPush(parseRefUpdates(update(tip, legacy)), {
    bufferBytes: 64,
    remote: "origin",
    root,
  });
  assert.deepEqual(scan, {
    notChecked: ["refs/heads/x: its new commits overflow the read buffer"],
    records: [],
    unsigned: [],
  });
});

void test("leaves a deletion alone and checks a tag like a branch", (context) => {
  const { legacy, root, tip, unsignedChange } = signedRepository(context);
  const deletion = `(delete) ${zero} refs/heads/x ${unsignedChange}\n`;
  const tag = `refs/tags/v1 ${unsignedChange} refs/tags/v1 ${zero}\n`;
  track(root, "origin/main", legacy);
  assert.deepEqual(flagged(root, deletion), []);
  assert.deepEqual(flagged(root, tag), ["unsigned change"], "a tag carries it");
  assert.deepEqual(
    flagged(root, deletion + update(tip, zero) + tag),
    ["imitation", "unsigned change"],
    "a branch pushed beside them is still checked",
  );
});

void test("flags the commits a real Git commit makes without signing", (context) => {
  const { initial, root, second } = pushRepository(context);
  assert.deepEqual(flagged(root, update(second, initial)), ["second", "first"]);
});

/** A fix the repository forbids: it rewrites history. */
const rewritesHistory = /amend|rebase|--force|push -f/iu;

void test("names the unsigned commits and the fix", (context) => {
  const { legacy, root, tip, unsigned } = signedRepository(context);
  const check = (/** @type {string} */ local, /** @type {string} */ remote) =>
    checkSignatures(parseRefUpdates(update(local, remote)), {
      remote: "origin",
      root,
    });
  assert.deepEqual(check(tip, tip), { notes: [], problems: [] });

  const outcome = check(tip, legacy);
  assert.equal(outcome.problems.length, 3);
  assert.match(outcome.problems[1] ?? "", /^[0-9a-f]{8} imitation$/u);
  assert.match(outcome.fix ?? "", /git config commit\.gpgsign true/u);
  assert.match(outcome.fix ?? "", /git switch -c <new-branch> origin\/main/u);
  assert.match(
    outcome.fix ?? "",
    /git merge --squash <this-branch>/u,
    "a clone that names no root gets the squash steps",
  );
  assert.doesNotMatch(outcome.fix ?? "", rewritesHistory);

  const newest = Array.from({ length: 6 }, (_, index) => index).reduce(
    (parent, index) => unsigned(`unsigned ${String(index)}`, parent),
    tip,
  );
  const many = check(newest, tip);
  assert.equal(many.problems.length, 7, "a count, five commits, the rest");
  assert.match(many.problems[0] ?? "", /^6 commit\(s\)/u);
  assert.equal(many.problems.at(-1), "and 1 more");
});

/**
 * Commits a `.github/history-root` that names `sha`, as the public main does.
 * @param {(arguments_: ReadonlyArray<string>) => string} git
 * @param {string} root @param {string} sha
 */
const nameHistoryRoot = (git, root, sha) => {
  mkdirSync(join(root, ".github"), { recursive: true });
  writeFileSync(join(root, historyRootFile), `${sha}\n`);
  git(["add", historyRootFile]);
  git(["commit", "--quiet", "--message", "name the history root"]);
};

/**
 * A repository on branch `feature`, which adds `feature-file`, while
 * `origin/main` gained `main-file` since the branch point. Both grow from the
 * root `.github/history-root` names.
 * @param {import("node:test").TestContext} context
 */
const divergedRepository = (context) => {
  const branches = realpathSync(mkdtempSync(join(tmpdir(), "maia-carry-")));
  context.after(() => {
    rmSync(branches, { force: true, recursive: true });
  });
  initializeFixtureRepository(branches);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: branches }).trim();
  const commitFile = (/** @type {string} */ name) => {
    writeFileSync(join(branches, name), `${name}\n`);
    git(["add", name]);
    git(["commit", "--quiet", "--message", name]);
  };
  git(["switch", "--quiet", "--create", "main"]);
  commitFile("base");
  nameHistoryRoot(git, branches, git(["rev-parse", "HEAD"]));
  git(["switch", "--quiet", "--create", "feature"]);
  commitFile("feature-file");
  git(["switch", "--quiet", "main"]);
  commitFile("main-file");
  track(branches, "origin/main", git(["rev-parse", "HEAD"]));
  git(["switch", "--quiet", "feature"]);
  return git;
};

/**
 * A clone's branch `feature` from the pre-public history, which shares no
 * commit with `origin/main`. `legacy`, the old main, holds `old-file`; the
 * branch adds `feature-file`, merges `legacy` once it gained `legacy-later`,
 * then adds `feature-second`. The new main is an orphan with `main-file`,
 * and its `.github/history-root` names its root. The clone stays on main:
 * the hook that runs is the checkout's, and the old checkout has no root
 * check, so the person pushes `feature` from the new main.
 * @param {import("node:test").TestContext} context
 */
const foreignRepository = (context) => {
  const branches = realpathSync(mkdtempSync(join(tmpdir(), "maia-foreign-")));
  context.after(() => {
    rmSync(branches, { force: true, recursive: true });
  });
  initializeFixtureRepository(branches);
  const git = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: branches }).trim();
  const commitFile = (/** @type {string} */ name) => {
    writeFileSync(join(branches, name), `${name}\n`);
    git(["add", name]);
    git(["commit", "--quiet", "--message", name]);
  };
  git(["switch", "--quiet", "--create", "legacy"]);
  commitFile("old-file");
  git(["switch", "--quiet", "--create", "feature"]);
  commitFile("feature-file");
  git(["switch", "--quiet", "legacy"]);
  commitFile("legacy-later");
  git(["switch", "--quiet", "feature"]);
  git(["merge", "--quiet", "--no-edit", "legacy"]);
  commitFile("feature-second");
  git(["switch", "--quiet", "--orphan", "main"]);
  commitFile("main-file");
  nameHistoryRoot(git, branches, git(["rev-parse", "HEAD"]));
  track(branches, "origin/main", git(["rev-parse", "HEAD"]));
  return { git, root: branches };
};

/**
 * The steps of the signature fix for a push of `feature` as a new branch.
 * @param {string} root @param {(arguments_: ReadonlyArray<string>) => string} git
 */
const carrySteps = (root, git) => {
  const fix =
    checkSignatures(
      parseRefUpdates(update(git(["rev-parse", "feature"]), zero)),
      {
        remote: "origin",
        root,
      },
    ).fix ?? "";
  const steps = /\((git switch [^)]*)\)/u.exec(fix)?.[1];
  assert.ok(steps !== undefined, fix);
  return { fix, steps };
};

/**
 * Runs the steps a fix text names, as a person would, on `feature`, with
 * each placeholder in `names` filled in. A fixture has no signing key: the
 * commit step runs unsigned, with a message.
 * @param {(arguments_: ReadonlyArray<string>) => string} git @param {string} steps
 * @param {Readonly<Record<string, string>>} [names]
 */
const followSteps = (git, steps, names = {}) => {
  steps
    .split(/, (?:then )?/u)
    .map((step) =>
      Object.entries({
        "<new-branch>": "carried",
        "<this-branch>": "feature",
        ...names,
      })
        .reduce((text, [name, value]) => text.replaceAll(name, value), step)
        .split(" "),
    )
    .forEach(([command, ...arguments_]) => {
      assert.equal(command, "git");
      git(
        arguments_[0] === "commit"
          ? ["commit", "--quiet", "--message", "carried"]
          : arguments_,
      );
    });
};

void test("the fix's steps keep the commits main gained since the branch point", (context) => {
  const git = divergedRepository(context);
  const { steps } = carrySteps(git(["rev-parse", "--show-toplevel"]), git);
  assert.match(steps, /git merge --squash <this-branch>/u);
  assert.match(steps, /git commit -S -m "<message>"$/u);
  followSteps(git, steps);
  assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"]), "carried");
  assert.equal(git(["rev-parse", "HEAD^"]), git(["rev-parse", "origin/main"]));
  assert.equal(
    git(["diff", "--name-status", "origin/main", "HEAD"]),
    "A\tfeature-file",
  );
});

void test("the fix's steps carry only a pre-public branch's own commits onto the new main", (context) => {
  const { git, root } = foreignRepository(context);
  const { fix, steps } = carrySteps(root, git);
  followSteps(git, steps, {
    "<old-base>": git(["merge-base", "feature", "legacy"]),
  });
  assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"]), "carried");
  assert.equal(git(["rev-parse", "HEAD^"]), git(["rev-parse", "origin/main"]));
  assert.equal(
    git(["diff", "--name-status", "origin/main", "HEAD"]),
    "A\tfeature-file\nA\tfeature-second",
    "only the branch's own change arrives",
  );
  assert.equal(
    git(["ls-files"]),
    `${historyRootFile}\nfeature-file\nfeature-second\nmain-file`,
    "no old-history file appears, and main's files stay",
  );
  assert.match(
    fix,
    /<old-base> is the old main commit the branch started from: git merge-base <this-branch> <old-main>/u,
  );
  assert.doesNotMatch(fix, rewritesHistory);
  assert.ok(
    historyRootFix.includes(prePublicCarry),
    "the history root step prints the same steps",
  );
});

void test("the fix's steps keep the old main out when the old base comes from the branch's own log", (context) => {
  const { git, root } = foreignRepository(context);
  const { fix, steps } = carrySteps(root, git);
  const ownLine = git(["log", "--first-parent", "--format=%H %s", "feature"])
    .split("\n")
    .map((line) => line.split(" "));
  const firstOwn = ownLine.findIndex(
    ([, subject]) => subject === "feature-file",
  );
  followSteps(git, steps, { "<old-base>": ownLine[firstOwn + 1]?.[0] ?? "" });
  assert.equal(
    git(["diff", "--name-status", "origin/main", "HEAD"]),
    "A\tfeature-file\nA\tfeature-second",
    "what the merge of the old main brought in stays out",
  );
  assert.match(
    fix,
    /else the commit listed just below the branch's first own commit in git log --first-parent <this-branch>/u,
  );
  assert.match(
    fix,
    /a branch merged into this one is skipped too, so cherry-pick its commits on their own/u,
    "the text warns that --first-parent skips a merged branch's commits",
  );
});

/**
 * The hook's decisions for a push, with a gate that counts its calls.
 * @param {string} root @param {string | Error} input @param {string} [base]
 */
const decide = async (root, input, base = "main") => {
  /** @type {Array<string | undefined>} */
  const gateCalls = [];
  const outcome = await prePushOutcome({
    base,
    gate: (since) => {
      gateCalls.push(since);
      return Promise.resolve({ name: "gate", problems: [], seconds: 0 });
    },
    input,
    remote: "origin",
    root,
  });
  return { gateCalls, outcome };
};

void test("refuses an unsigned push before the gate runs", async (context) => {
  const { legacy, root, unsignedChange } = signedRepository(context);
  const { gateCalls, outcome } = await decide(
    root,
    update(unsignedChange, legacy),
  );
  assert.deepEqual(gateCalls, [], "the gate never runs");
  assert.deepEqual(
    outcome.steps.map(({ name, problems }) => [name, problems.length > 0]),
    [["Commit signatures", true]],
  );
  assert.equal(outcome.summary, "unsigned commits");
});

void test("runs the gate for a signed push, and keeps what it did not check", async (context) => {
  const { imitation, root, tip } = signedRepository(context);
  const signed = await decide(root, update(tip, imitation));
  assert.deepEqual(signed.gateCalls, [undefined]);
  assert.deepEqual(
    signed.outcome.steps.map(({ name }) => name),
    ["Commit signatures", "gate"],
  );
  const unknown = await decide(root, update(tip, commit));
  assert.equal(unknown.gateCalls.length, 1, "an unknown range goes on");
  assert.equal(unknown.outcome.steps[0]?.notes?.length, 1);
  const deletion = await decide(root, `(delete) ${zero} refs/heads/x ${tip}\n`);
  assert.deepEqual([deletion.gateCalls, deletion.outcome.steps], [[], []]);
});

void test("gates commits a remote-tracking ref already holds: a name is no proof", async (context) => {
  const { first, root, second } = pushRepository(context);
  track(root, "origin/main", second);
  const held = await decide(root, update(first, zero), "origin/main");
  assert.deepEqual(held.gateCalls, [undefined]);
  assert.deepEqual(
    held.outcome.steps.map(({ name }) => name),
    ["Commit signatures", "gate"],
  );
  const both = await decide(
    root,
    update(first, zero) + `HEAD ${second} refs/heads/y ${zero}\n`,
    "origin/main",
  );
  assert.equal(both.gateCalls.length, 1, "two refs, one gate");
});

/**
 * The hook's decisions with a genericity step that returns `result`; it
 * records the bases it receives.
 * @param {string} root
 * @param {Readonly<{ base: string; input: string | Error; notes?: ReadonlyArray<string>; problems: ReadonlyArray<string> }>} push
 */
const decideScanned = async (root, { base, input, notes, problems }) => {
  /** @type {Array<string>} */
  const bases = [];
  /** @type {Array<string | undefined>} */
  const gateCalls = [];
  const outcome = await prePushOutcome({
    base,
    gate: (since) => {
      gateCalls.push(since);
      return Promise.resolve({ name: "gate", problems: [], seconds: 0 });
    },
    genericity: (scanned) => {
      bases.push(scanned);
      return Promise.resolve({
        name: "Genericity",
        notes,
        problems,
        seconds: 0,
      });
    },
    input,
    remote: "origin",
    root,
  });
  return { bases, gateCalls, outcome };
};

void test("stops a push that holds a denylisted term before the gate runs", async (context) => {
  const { initial, root, second } = stampedFollowUp(context);
  const { bases, gateCalls, outcome } = await decideScanned(root, {
    base: initial,
    input: update(second, zero),
    problems: ["a.txt:1"],
  });
  assert.deepEqual(bases, [initial]);
  assert.deepEqual(gateCalls, [], "the gate never runs");
  assert.deepEqual(
    outcome.steps.map(({ name, problems }) => [name, problems.length]),
    [
      ["Commit signatures", 0],
      ["Genericity", 1],
    ],
  );
  assert.equal(outcome.summary, "deployment-specific identifiers");
});

const unverifiedNote = ["GEN unverified: no terms"];

void test("scans a stamped tree too, and the stamp still skips the gate", async (context) => {
  const { initial, root, second } = stampedFollowUp(context);
  const trailer = signedCommit(root, second);
  const { gateCalls, outcome } = await decideScanned(root, {
    base: initial,
    input: update(trailer, second),
    notes: unverifiedNote,
    problems: [],
  });
  assert.deepEqual(gateCalls, []);
  assert.deepEqual(
    outcome.steps.map(({ name }) => name),
    ["Commit signatures", "Genericity", "Size gate", "Growth budget"],
  );
});

void test("keeps the note of an unverified scan and goes on to the gate", async (context) => {
  const { initial, root, second } = stampedFollowUp(context);
  const change = signedCommit(root, second, { files: { changed: "changed" } });
  const { gateCalls, outcome } = await decideScanned(root, {
    base: initial,
    input: update(change, second),
    notes: unverifiedNote,
    problems: [],
  });
  assert.deepEqual(gateCalls, [second]);
  assert.deepEqual(
    outcome.steps.map(({ name, notes }) => [name, notes?.length]),
    [
      ["Commit signatures", 0],
      ["Genericity", 1],
      ["gate", undefined],
    ],
  );
});

void test("does not scan a push the signature check refused", async (context) => {
  const { legacy, root, unsignedChange } = signedRepository(context);
  const { bases } = await decideScanned(root, {
    base: "main",
    input: update(unsignedChange, legacy),
    problems: [],
  });
  assert.deepEqual(bases, []);
});

void test("scans the files and the new commits, and fails only on a match", async (context) => {
  const { initial, root } = pushRepository(context);
  const step = (/** @type {string} */ denylist) =>
    genericityStep(root, initial, {
      environment: { ["MAIA_GEN_DENYLIST"]: denylist },
    });
  const unset = await step("");
  assert.deepEqual(unset.problems, []);
  assert.match(unset.notes?.[0] ?? "", /^GEN unverified: /u);
  const clean = await step("node-zeta-private");
  assert.deepEqual([clean.problems, clean.notes], [[], []]);
  const found = await step("FIRST");
  assert.ok(found.problems.length > 1);
  assert.ok(found.problems.every((line) => !/first/iu.test(line)));
  assert.match(found.fix ?? "", /the log never prints what matched/u);
  assert.match(found.fix ?? "", /add a commit/u);
  assert.match(
    found.fix ?? "",
    /git commit -S -m "<message>"/u,
    "a squash pre-fills the old messages, which may hold the term",
  );
  assert.doesNotMatch(found.fix ?? "", rewritesHistory);
});

/** A made-up account's noreply identity, which the identity rules accept. */
const noreplyPerson =
  "Tooling <1+tooling@users.noreply.github.com> 1790000000 +0000";

/**
 * The hook's decisions with the real public-data and genericity steps, a
 * term list of `terms` (the synthetic term is `example.com`) and a gate
 * that records its calls.
 * @param {string} root @param {string} base
 * @param {Readonly<{ input: string; terms: string }>} push
 */
const decidePublic = async (root, base, { input, terms }) => {
  /** @type {Array<string | undefined>} */
  const gateCalls = [];
  const outcome = await prePushOutcome({
    base,
    gate: (since) => {
      gateCalls.push(since);
      return Promise.resolve({ name: "gate", problems: [], seconds: 0 });
    },
    genericity: (scanned, outgoing) =>
      genericityStep(root, scanned, {
        environment: { ["MAIA_GEN_DENYLIST"]: terms },
        outgoing,
      }),
    input,
    publicData: (outgoing) => publicDataStep(outgoing, root),
    remote: "origin",
    root,
  });
  return { gateCalls, outcome };
};

/**
 * `pushRepository` with `origin/main` at `second`, then `added` on it, which
 * adds ROADMAP.md, and `removed`, which removes it again.
 * @param {import("node:test").TestContext} context
 */
const planningPush = (context) => {
  const { initial, root, second } = pushRepository(context);
  track(root, "origin/main", second);
  const added = signedCommit(root, second, {
    files: { ["ROADMAP.md"]: "x" },
    identity: noreplyPerson,
  });
  runIsolatedGit({
    arguments: ["rm", "--quiet", "--cached", "ROADMAP.md"],
    cwd: root,
  });
  const removed = signedCommit(root, added, { identity: noreplyPerson });
  return { added, initial, removed, root };
};

void test("stops a push whose intermediate commit adds a planning path before the gate, without a term list", async (context) => {
  const { added, initial, removed, root } = planningPush(context);
  const push = { input: update(removed, zero), terms: "" };
  const { gateCalls, outcome } = await decidePublic(root, initial, push);
  assert.deepEqual(gateCalls, [], "nothing reaches the transport");
  assert.deepEqual(
    outcome.steps.map(({ name, problems }) => [name, problems.length]),
    [
      ["Commit signatures", 0],
      ["Public data", 1],
    ],
  );
  assert.ok(
    outcome.steps[1]?.problems[0]?.startsWith(
      `${added.slice(0, 8)} adds planning material: changed file 1 `,
    ),
  );
  assert.equal(outcome.summary, "private data in what the push sends");
  assert.doesNotMatch(outcome.steps[1]?.fix ?? "", rewritesHistory);
  const passed = await decidePublic(root, initial, {
    input: update(removed, added),
    terms: "",
  });
  assert.equal(passed.gateCalls.length, 1, "the commit removing it passes");
});

/**
 * `pushRepository` with `origin/main` at `second`, then two signed commits
 * on it, `named` (its message holds the synthetic term) and `clean` (HEAD),
 * and an annotated tag of `second` whose message holds the term.
 * @param {import("node:test").TestContext} context
 */
const termPush = (context) => {
  const { initial, root, second } = pushRepository(context);
  track(root, "origin/main", second);
  const named = signedCommit(root, second, {
    identity: noreplyPerson,
    message: "docs: see example.com",
  });
  const clean = signedCommit(root, second, { identity: noreplyPerson });
  const tag = runIsolatedGit({
    arguments: ["hash-object", "-w", "-t", "tag", "--stdin"],
    cwd: root,
    input: `object ${second}\ntype commit\ntag v1\ntagger ${noreplyPerson}\n\nrelease for example.com\n`,
  }).trim();
  return { clean, initial, named, root, tag };
};

void test("scans every pushed ref's new commits and annotated tags for a private term before the gate", async (context) => {
  const { clean, initial, named, root, tag } = termPush(context);
  const inputs = [
    `${update(clean, zero)}refs/heads/y ${named} refs/heads/y ${zero}\n`,
    `refs/tags/v1 ${tag} refs/tags/v1 ${zero}\n`,
  ];
  const refused = await Promise.all(
    inputs.map((input) =>
      decidePublic(root, initial, { input, terms: "example.com" }),
    ),
  );
  refused.forEach(({ gateCalls, outcome }) => {
    assert.deepEqual(gateCalls, [], "refused before the transport");
    assert.equal(outcome.summary, "deployment-specific identifiers");
    const problems = outcome.steps.at(-1)?.problems ?? [];
    assert.ok(problems.length > 1);
    assert.ok(problems.every((line) => !/example|[0-9a-f]{40}/iu.test(line)));
  });
  assert.deepEqual(
    refused.map(({ outcome }) => outcome.steps.at(-1)?.problems[0]),
    [
      `commit ${named.slice(0, 8)}: line 1`,
      `tag ${tag.slice(0, 8)} message: line 1`,
    ],
    "a short id, and a tag's line counted in its message",
  );
});

void test("passes every pushed ref and tag when the term list does not name the placeholder", async (context) => {
  const { clean, initial, named, root, tag } = termPush(context);
  const inputs = [
    `${update(clean, zero)}refs/heads/y ${named} refs/heads/y ${zero}\n`,
    `refs/tags/v1 ${tag} refs/tags/v1 ${zero}\n`,
  ];
  const passed = await Promise.all(
    [
      ...inputs.map((input) => ({ input, terms: "zeta-private-term" })),
      { input: update(clean, zero), terms: "example.com" },
    ].map((push) => decidePublic(root, initial, push)),
  );
  assert.deepEqual(
    passed.map(({ gateCalls }) => gateCalls.length),
    [1, 1, 1],
    "a term list that does not name the placeholder passes, and so does a clean ref",
  );
});

/**
 * `pushRepository` with `sibling` and `bad` on `second` (`bad` adds
 * ROADMAP.md), an annotated tag of `bad`, and the pushes that send it some
 * other way than a new branch: a lightweight tag, an annotated one, a
 * deletion beside a branch, and a force update from `sibling`. `track_`
 * records `origin/main` at `second`.
 * @param {import("node:test").TestContext} context @param {boolean} track_
 */
const bypassPushes = (context, track_) => {
  const { initial, root, second } = pushRepository(context);
  if (track_) track(root, "origin/main", second);
  const sibling = signedCommit(root, second, { identity: noreplyPerson });
  const bad = signedCommit(root, second, {
    files: { ["ROADMAP.md"]: "x" },
    identity: noreplyPerson,
  });
  const tag = runIsolatedGit({
    arguments: ["hash-object", "-w", "-t", "tag", "--stdin"],
    cwd: root,
    input: `object ${bad}\ntype commit\ntag v2\ntagger ${noreplyPerson}\n\nrelease\n`,
  }).trim();
  const deletion = `(delete) ${zero} refs/heads/old ${second}\n`;
  return {
    deletion,
    initial,
    inputs: [
      `refs/tags/v1 ${bad} refs/tags/v1 ${zero}\n`,
      `refs/tags/v2 ${tag} refs/tags/v2 ${zero}\n`,
      `${deletion}${update(bad, zero)}`,
      `HEAD ${bad} refs/heads/x ${sibling}\n`,
    ],
    root,
  };
};

void test("refuses what a lightweight or annotated tag, a push with a deletion or a force update sends", async (context) => {
  const { deletion, initial, inputs, root } = bypassPushes(context, true);
  const outcomes = await Promise.all(
    inputs.map((input) => decidePublic(root, initial, { input, terms: "" })),
  );
  outcomes.forEach(({ gateCalls, outcome }, index) => {
    assert.deepEqual(gateCalls, [], `push ${String(index)} reached the gate`);
    assert.equal(outcome.summary, "private data in what the push sends");
    assert.ok(
      outcome.steps
        .at(-1)
        ?.problems.some((line) => line.includes(" adds planning material: ")),
    );
  });
  const alone = await decidePublic(root, initial, {
    input: deletion,
    terms: "",
  });
  assert.equal(alone.outcome.summary, "nothing to check (deletions only)");
});

void test("refuses a new branch whose commits this clone cannot list", async (context) => {
  const { initial, inputs, root } = bypassPushes(context, false);
  const { gateCalls, outcome } = await decidePublic(root, initial, {
    input: inputs[2] ?? "",
    terms: "",
  });
  assert.deepEqual(gateCalls, []);
  const step = outcome.steps.find(({ name }) => name === "Public data");
  assert.match(
    step?.problems[0] ?? "",
    /^not listed, so refused: refs\/heads\/x: /u,
  );
  assert.match(step?.fix ?? "", /git fetch <remote>/u);
});

void test("notes the description paragraph a change's acceptance trailers need, and never fails", async (context) => {
  const { initial, root, second } = pushRepository(context);
  const none = await trailersStep(root, initial);
  assert.deepEqual(
    [none.name, none.notes, none.problems],
    ["Description trailers", [], []],
  );
  const growth = "Growth-Accepted: a new slice";
  const metrics = "Metrics-Accepted: cli.standalone.bytes the hold adds 2 KiB";
  signedCommit(root, second, { message: `feat: a\n\n${growth}\n${metrics}` });
  const carried = await trailersStep(root, initial);
  assert.deepEqual(carried.problems, []);
  assert.match(
    carried.notes?.[0] ?? "",
    /description-trailers\.mjs --print --base [0-9a-f]+ prints it/u,
  );
  assert.deepEqual(carried.notes?.slice(1), [growth, metrics]);
  const unknown = await trailersStep(root, "no-such-commit");
  assert.deepEqual(unknown.problems, []);
  assert.match(unknown.notes?.[0] ?? "", /^not checked: /u);
});

void test("names the change set's Loop-Time line when the pushed tree's stamp timed the gate, and nothing without it", async (context) => {
  const { initial, root } = pushRepository(context);
  /** @type {import("../quality/gate-stamp.mjs").Stamp} */
  const stamp = {
    at: "2026-12-05T18:00:00.000Z",
    base: initial,
    environment: "e".repeat(64),
    node: "v24.0.0@0000000000000000",
    tree: "f".repeat(40),
  };
  const timed = await trailersStep(root, initial, { ...stamp, seconds: "181" });
  assert.deepEqual(timed.problems, []);
  assert.match(
    timed.notes?.at(-1) ?? "",
    /records this change set's local loop time: Loop-Time: 181 s$/u,
  );
  const quick = await trailersStep(root, initial, stamp);
  assert.deepEqual(quick.notes, []);
});

void test("adds the trailer note after the gate when the hook is given it", async (context) => {
  const { imitation, root, tip } = signedRepository(context);
  /** @type {Array<string>} */
  const bases = [];
  const outcome = await prePushOutcome({
    base: imitation,
    gate: () => Promise.resolve({ name: "gate", problems: [], seconds: 0 }),
    input: update(tip, imitation),
    remote: "origin",
    root,
    trailers: (base) => {
      bases.push(base);
      return Promise.resolve({
        name: "Description trailers",
        notes: ["a note"],
        problems: [],
        seconds: 0,
      });
    },
  });
  assert.deepEqual(bases, [imitation]);
  assert.deepEqual(
    outcome.steps.map(({ name }) => name),
    ["Commit signatures", "gate", "Description trailers"],
  );
});

const start = Date.parse("2026-10-23T10:00:00Z");

/**
 * The fixture repository after a gate from `initial` passed on `second`'s tree
 * at `at`, as `pnpm check:changed` records it.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ at?: number }>} [options]
 */
const gatedRepository = (context, { at = start } = {}) => {
  const repository = pushRepository(context);
  const { initial, root } = repository;
  const gate = runStamped({ from: initial, now: at, root, run: () => 0 });
  assert.notEqual(gate.stamp, undefined, "the fixture's gate stamped the tree");
  const stamps = (/** @type {string} */ input) =>
    passedStamps(parseRefUpdates(input), { base: initial, now: start, root });
  return { ...repository, stamps };
};

void test("covers a branch by its tip, as the gate checks it, not by the commits below", (context) => {
  const { first, second, stamps } = gatedRepository(context);
  assert.equal(stamps(update(first, zero)), undefined, "no stamp for `first`");
  assert.equal(
    stamps(update(second, zero))?.length,
    1,
    "the tip's stamp covers the push, with `first` unstamped below it",
  );
});

void test("runs the gate for a tree without a stamp", (context) => {
  const { first, other, second, stamps } = gatedRepository(context);
  assert.equal(stamps(update(first, zero)), undefined, "another tree");
  assert.equal(stamps(update(other, zero)), undefined, "another branch");
  assert.equal(
    stamps(update(second, zero) + `HEAD ${other} refs/heads/y ${zero}\n`),
    undefined,
    "two branches, one without a stamp",
  );
});

void test("runs the gate when the working tree is dirty", (context) => {
  const { root, second, stamps } = gatedRepository(context);
  writeFileSync(join(root, "scratch"), "scratch\n");
  assert.equal(stamps(update(second, zero)), undefined);
});

void test("returns no stamp for a deletion or an empty update", (context) => {
  const { stamps } = gatedRepository(context);
  assert.equal(stamps(`(delete) ${zero} refs/heads/x ${commit}\n`), undefined);
  assert.equal(stamps(""), undefined);
});

void test("names the tree and the time of the stamp it relies on", (context) => {
  const { second, stamps } = gatedRepository(context);
  const found = stamps(update(second, zero)) ?? [];
  assert.equal(
    describeStamps(found),
    `quick checks already passed for tree ${found[0]?.tree.slice(0, 8) ?? ""} at 2026-10-23 10:00 UTC`,
  );
});

void test("refuses an unsigned push even when its tree has a stamp", async (context) => {
  const { initial, root, second } = gatedRepository(context, {
    at: Date.now(),
  });
  track(root, "origin/main", initial);
  const { gateCalls, outcome } = await decide(
    root,
    update(second, zero),
    initial,
  );
  assert.deepEqual(gateCalls, [], "no gate, and no skip");
  assert.deepEqual(
    outcome.steps.map(({ name, problems }) => [name, problems.length > 0]),
    [["Commit signatures", true]],
  );
  assert.equal(outcome.summary, "unsigned commits");
});

/** Run both budgets before changing the trailers. @param {string} root @param {string} base */
const stampBudgets = (root, base) => {
  const exit = runGate({
    base,
    dryRun: false,
    execute: () =>
      Number(
        checkSize(root, { base, head: "HEAD" }).fails ||
          growthVerdict(changeGrowth(root, base)) === "fail",
      ),
    quick: true,
    root,
  });
  assert.equal(exit, 0);
};

void test("a stamped tree still needs separate size and growth approvals", async (context) => {
  const { root, second } = pushRepository(context);
  const base = signedCommit(root, second, {
    files: { ["big.mjs"]: "work();\n".repeat(400) },
  });
  const size = "Size-Accepted: big.mjs the fixture grows an existing file";
  const growth = "Growth-Accepted: the fixture adds 450 source lines";
  const both = `${size}\n${growth}`;
  signedCommit(root, base, {
    files: { ["big.mjs"]: "work();\n".repeat(850) },
    message: `feat: big\n\n${both}`,
  });
  stampBudgets(root, base);
  const failures = async (/** @type {string} */ trailers) => {
    const tip = signedCommit(root, base, {
      message: `chore: same tree\n\n${trailers}`,
    });
    const { gateCalls, outcome } = await decide(root, update(tip, base), base);
    assert.deepEqual(gateCalls, [], "the tree stamp covers the quick checks");
    return outcome.steps
      .filter(({ problems }) => problems.length > 0)
      .map(({ name }) => name);
  };
  assert.deepEqual(await failures(growth), ["Size gate"]);
  assert.deepEqual(await failures(size), ["Growth budget"]);
  assert.deepEqual(await failures(""), ["Size gate", "Growth budget"]);
  assert.deepEqual(await failures(both), []);
});

/**
 * Moves HEAD to a commit on `parent` that carries a signature header, so the
 * signature step passes; the bytes are not a real signature. It adds `files`
 * to the tree and keeps the parent's tree without any. `identity` names its
 * author and committer.
 * @param {string} root @param {string} parent
 * @param {Readonly<{ files?: Readonly<Record<string, string>>; identity?: string; message?: string }>} [change]
 */
const signedCommit = (
  root,
  parent,
  { files = {}, identity = person("Tooling"), message = "chore: trailer" } = {},
) => {
  const git = (
    /** @type {ReadonlyArray<string>} */ arguments_,
    /** @type {string} */ input = "",
  ) => runIsolatedGit({ arguments: arguments_, cwd: root, input }).trim();
  Object.entries(files).forEach(([name, text]) => {
    writeFileSync(join(root, name), `${text}\n`);
    git(["add", name]);
  });
  const commitText = [
    `tree ${git(["write-tree"])}`,
    `parent ${parent}`,
    `author ${identity}`,
    `committer ${identity}`,
    ...fakeSignature,
    "",
    message,
    "",
  ].join("\n");
  const commitId = git(
    ["hash-object", "-w", "-t", "commit", "--stdin"],
    commitText,
  );
  git(["update-ref", "HEAD", commitId]);
  return commitId;
};

/**
 * `pushRepository` after a gate since `second` passed on its tree, as a
 * follow-up push to a branch that has `second` leaves it.
 * @param {import("node:test").TestContext} context
 */
const stampedFollowUp = (context) => {
  const repository = pushRepository(context);
  const exit = runGate({
    base: repository.initial,
    dryRun: false,
    execute: () => 0,
    quick: true,
    root: repository.root,
    since: repository.second,
  });
  assert.equal(exit, 0, "a follow-up gate checked since a commit");
  return repository;
};

void test("skips the gate for an empty signed commit pushed after a gate since the remote's commit", async (context) => {
  const { initial, root, second } = stampedFollowUp(context);
  const trailer = signedCommit(root, second);
  const followUp = await decide(root, update(trailer, second), initial);
  assert.deepEqual(followUp.gateCalls, [], "no second run of the gate");
  assert.deepEqual(
    followUp.outcome.steps.map(({ name, problems }) => [name, problems.length]),
    [
      ["Commit signatures", 0],
      ["Size gate", 0],
      ["Growth budget", 0],
    ],
  );
  assert.match(
    followUp.outcome.summary,
    /^signatures passed; quick checks already passed for tree [0-9a-f]{8} at /u,
  );
  track(root, "origin/main", second);
  const wider = await decide(root, update(trailer, zero), initial);
  assert.deepEqual(
    wider.gateCalls,
    [undefined],
    "a new branch needs the whole change, which the narrower gate did not check",
  );
});

/**
 * Moves HEAD to a signed merge commit combining `firstParent` and
 * `secondParent`.
 * @param {string} root @param {string} firstParent @param {string} secondParent
 */
const signedMerge = (root, firstParent, secondParent) => {
  const git = (
    /** @type {ReadonlyArray<string>} */ arguments_,
    /** @type {string} */ input = "",
  ) => runIsolatedGit({ arguments: arguments_, cwd: root, input }).trim();
  git(["merge", "--quiet", "--no-commit", "--no-ff", secondParent]);
  const merged = git(
    ["hash-object", "-w", "-t", "commit", "--stdin"],
    [
      `tree ${git(["write-tree"])}`,
      `parent ${firstParent}`,
      `parent ${secondParent}`,
      `author ${person("Tooling")}`,
      `committer ${person("Tooling")}`,
      ...fakeSignature,
      "",
      "merge: sync base",
      "",
    ].join("\n"),
  );
  git(["update-ref", "HEAD", merged]);
  git(["reset", "--quiet", "--hard", merged]);
  return merged;
};

void test("reuses a coverage-backed base stamp on a repeat fast-forward push", async (context) => {
  const { initial, root } = pushRepository(context);
  runIsolatedGit({
    arguments: ["reset", "--quiet", "--hard", initial],
    cwd: root,
  });
  const first = signedCommit(root, initial, { files: { ["a.md"]: "a" } });
  const second = signedCommit(root, first, { files: { ["b.md"]: "b" } });
  const exit = runGate({
    base: initial,
    dryRun: false,
    execute: () => 0,
    quick: true,
    root,
  });
  assert.equal(exit, 0);
  const repeat = await decide(root, update(second, first), initial);
  assert.deepEqual(repeat.gateCalls, [], "every required check already ran");
  assert.deepEqual(
    repeat.outcome.steps.map(({ name, problems }) => [name, problems.length]),
    [
      ["Commit signatures", 0],
      ["Size gate", 0],
      ["Growth budget", 0],
    ],
  );
  writeFileSync(join(root, "dirty"), "dirty\n");
  const dirty = await decide(root, update(second, first), initial);
  assert.deepEqual(dirty.gateCalls, [first], "dirty tree still misses");
});

void test("fails closed on multi-ref, HEAD+deletion, or same-tree non-HEAD pushes", async (context) => {
  const { initial, root } = pushRepository(context);
  runIsolatedGit({
    arguments: ["reset", "--quiet", "--hard", initial],
    cwd: root,
  });
  const first = signedCommit(root, initial, { files: { ["a.md"]: "a" } });
  const sameTree = signedCommit(root, first, { files: { ["b.md"]: "b" } });
  const head = signedCommit(root, sameTree);
  const stamped = runGate({
    base: initial,
    dryRun: false,
    execute: () => 0,
    quick: true,
    root,
  });
  assert.equal(stamped, 0);
  const cases = [
    update(head, sameTree) + `HEAD ${head} refs/heads/y ${sameTree}\n`,
    update(head, sameTree) + `(delete) ${zero} refs/heads/old ${sameTree}\n`,
    update(sameTree, first),
  ];
  const results = await Promise.all(
    cases.map((input) => decide(root, input, initial)),
  );
  assert.deepEqual(
    results.map(({ gateCalls }) => gateCalls),
    [[undefined], [undefined], [undefined]],
  );
});

void test("misses when a merged ESLint rule was not covered and names the --since command", async (context) => {
  const { initial, root } = pushRepository(context);
  const reset = (/** @type {string} */ rev) =>
    runIsolatedGit({
      arguments: ["reset", "--quiet", "--hard", rev],
      cwd: root,
    });
  reset(initial);
  const mainRule = signedCommit(root, initial, {
    files: { ["eslint.config.mjs"]: "export default [];" },
    message: "chore: add rule",
  });
  reset(initial);
  const pushed = signedCommit(root, initial, { files: { ["own.md"]: "own" } });
  const merged = signedMerge(root, pushed, mainRule);
  const stamped = runGate({
    base: mainRule,
    dryRun: false,
    execute: () => 0,
    quick: true,
    root,
  });
  assert.equal(stamped, 0);
  const push = await decide(root, update(merged, pushed), mainRule);
  assert.deepEqual(push.gateCalls, [pushed]);
  assert.ok(push.outcome.summary.includes(quickChecksCommand(pushed)));
});

void test("runs the gate when a ref or a commit range of the push went unchecked", async (context) => {
  const { root, second } = stampedFollowUp(context);
  const trailer = signedCommit(root, second);
  const unknownRange = await decide(root, update(trailer, zero), second);
  assert.deepEqual(unknownRange.gateCalls, [undefined], "no tracked branch");
  assert.equal(unknownRange.outcome.steps[0]?.notes?.length, 1);
  const unreadable = await decide(root, new Error("no ref list"), second);
  assert.deepEqual(unreadable.gateCalls, [undefined], "no ref list");
  track(root, "origin/main", second);
  const known = await decide(root, update(trailer, zero), second);
  assert.deepEqual(known.gateCalls, [], "the same push skips once it is known");
});

void test("runs the gate for a tree without a stamp, with its signatures checked first", async (context) => {
  const { root, second } = stampedFollowUp(context);
  const change = signedCommit(root, second, { files: { changed: "changed" } });
  const { gateCalls, outcome } = await decide(
    root,
    update(change, second),
    second,
  );
  assert.deepEqual(
    gateCalls,
    [second],
    "the gate runs since the remote's commit",
  );
  assert.deepEqual(
    outcome.steps.map(({ name, notes }) => [name, notes?.length]),
    [
      ["Commit signatures", 0],
      ["gate", undefined],
    ],
  );
});

void test("the hook runs the quick checks, never the gate that builds and tests", () => {
  assert.deepEqual(quickChecksArguments(), ["check:changed", "--quick"]);
  assert.deepEqual(quickChecksArguments("abc123"), [
    "check:changed",
    "--quick",
    "--since",
    "abc123",
  ]);
  assert.equal(quickChecksCommand(), "pnpm check:changed --quick");
  assert.equal(
    quickChecksCommand("abc123"),
    "pnpm check:changed --quick --since abc123",
  );
});

/**
 * The hook's decisions for a push to a repository whose public root is
 * `historyRoot`, with a gate that counts its calls.
 * @param {string} root @param {string} input @param {string} historyRoot
 */
const decideRooted = async (root, input, historyRoot) => {
  /** @type {Array<string | undefined>} */
  const gateCalls = [];
  const outcome = await prePushOutcome({
    base: "main",
    gate: (since) => {
      gateCalls.push(since);
      return Promise.resolve({ name: "gate", problems: [], seconds: 0 });
    },
    historyRoot,
    input,
    remote: "origin",
    root,
  });
  return { gateCalls, outcome };
};

void test("passes a branch rooted at the public root", async (context) => {
  const { imitation, legacy, root, tip } = signedRepository(context);
  const { gateCalls, outcome } = await decideRooted(
    root,
    update(tip, imitation),
    legacy,
  );
  assert.equal(gateCalls.length, 1);
  assert.deepEqual(
    outcome.steps.map(({ name, problems }) => [name, problems.length]),
    [
      ["Commit signatures", 0],
      ["History root", 0],
      ["gate", 0],
    ],
  );
});

void test("refuses a branch whose history reaches another root before the gate runs", async (context) => {
  const { imitation, legacy, root, tip } = signedRepository(context);
  const { signed } = commitWriter(root);
  const stale = signed("stale tip", signed("stale root"));
  // An old clone's tracking refs hold the old history, so the new commits the
  // signature step reads are none: the root check reads the whole history.
  track(root, "origin/main", stale);
  const inputs = [
    update(stale, zero),
    update(stale, tip),
    `refs/tags/old ${stale} refs/tags/old ${zero}\n` + update(tip, imitation),
  ];
  const decisions = await Promise.all(
    inputs.map((input) => decideRooted(root, input, legacy)),
  );
  decisions.forEach(({ gateCalls, outcome }) => {
    assert.deepEqual(gateCalls, [], "the gate never runs");
    assert.equal(outcome.summary, "foreign history");
    const [signatures, roots] = outcome.steps;
    assert.deepEqual(signatures?.problems, []);
    assert.equal(roots?.name, "History root");
    assert.equal(roots.fix, historyRootFix);
    assert.match(roots.problems[0] ?? "", /^1 root commit\(s\) other than /u);
  });
});

void test("checks no root for a push of deletions or of nothing", async (context) => {
  const { legacy, root, tip } = signedRepository(context);
  const decisions = await Promise.all(
    [`(delete) ${zero} refs/heads/x ${tip}\n`, ""].map((input) =>
      decideRooted(root, input, legacy),
    ),
  );
  decisions.forEach(({ gateCalls, outcome }) => {
    assert.deepEqual([gateCalls, outcome.steps], [[], []]);
  });
});

void test("notes a clone that names no valid root and runs the other checks", async (context) => {
  const { imitation, root, tip } = signedRepository(context);
  const { gateCalls, outcome } = await decideRooted(
    root,
    update(tip, imitation),
    "",
  );
  assert.equal(gateCalls.length, 1);
  const roots = outcome.steps.find(({ name }) => name === "History root");
  assert.deepEqual(roots?.problems, []);
  assert.match(
    (roots?.notes ?? []).join(" "),
    /^not checked: .*missing or holds no commit SHA/u,
  );
});
