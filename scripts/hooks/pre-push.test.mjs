import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  checkSignatures,
  gateNeeded,
  parseRefUpdates,
  prePushOutcome,
  pushedSince,
  pushesCommits,
  scanPush,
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

void test("checks a push that updates a branch, not deletions or tags", () => {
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
  assert.equal(pushesCommits([deletion, tag]), false);
  assert.equal(pushesCommits([]), false);
});

void test("runs the gate when Git's input cannot be read", () => {
  assert.equal(gateNeeded(new Error("EAGAIN")), true);
  assert.equal(gateNeeded(""), false);
  assert.equal(gateNeeded(`(delete) ${zero} refs/heads/x ${commit}\n`), false);
  assert.equal(gateNeeded(`HEAD ${commit} refs/heads/x ${zero}\n`), true);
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

/**
 * A fixture repository with commits `first` and `second` on its branch, and
 * `other` on a branch from the initial commit.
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
    unsigned: [],
  });
});

void test("leaves deletions and tags alone", (context) => {
  const { legacy, root, tip, unsignedChange } = signedRepository(context);
  const deletion = `(delete) ${zero} refs/heads/x ${unsignedChange}\n`;
  const tag = `refs/tags/v1 ${unsignedChange} refs/tags/v1 ${zero}\n`;
  assert.deepEqual(flagged(root, deletion + tag), []);
  track(root, "origin/main", legacy);
  assert.deepEqual(
    flagged(root, deletion + tag + update(tip, zero)),
    ["imitation", "unsigned change"],
    "a branch pushed beside them is still checked",
  );
});

void test("flags the commits a real Git commit makes without signing", (context) => {
  const { initial, root, second } = pushRepository(context);
  assert.deepEqual(flagged(root, update(second, initial)), ["second", "first"]);
});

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
  assert.match(outcome.fix ?? "", /git commit --amend -S --no-edit/u);
  assert.match(outcome.fix ?? "", /git rebase --exec/u);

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
 * The hook's decisions with a gate that counts its calls.
 * @param {string} root @param {string} input
 */
const decide = async (root, input) => {
  /** @type {Array<string | undefined>} */
  const gateCalls = [];
  const outcome = await prePushOutcome({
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
