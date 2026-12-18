import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  draftProblems,
  outgoingObjects,
  outgoingProblems,
} from "./outgoing.mjs";

/**
 * Every value here is plainly fake: `example.com` is the synthetic private
 * term, `1+tooling` a made-up account and the home folders made-up names.
 */
const noreply = "Tooling <1+tooling@users.noreply.github.com> 1790000000 +0000";
const placeholder = "Tooling <user@example.com> 1790000000 +0000";
const masked = "u***@e***.com";

/** @param {string} terms */
const withTerms = (terms) => ({
  environment: { ["MAIA_GEN_DENYLIST"]: terms },
  root: repositoryRoot,
});

/** The listing a planning finding names; the scan reads it with `-z`. */
const listing =
  "diff-tree -r --no-commit-id --name-only --root -m --first-parent --diff-filter=d --no-renames";

/** A commit or tag id's short form, as findings print it. @param {string} sha */
const short = (sha) => sha.slice(0, 8);

/**
 * @typedef {(arguments_: ReadonlyArray<string>, input?: string) => string} Git
 * @typedef {Readonly<{ add?: Readonly<Record<string, string>>; author?: string; message?: string; parent?: string; remove?: ReadonlyArray<string> }>} Change
 */

/**
 * Stages a change and writes its commit as a raw object, with the author it
 * names.
 * @param {string} root @param {Git} git @param {Change} change
 */
const writeCommit = (
  root,
  git,
  {
    add = {},
    author = noreply,
    message = "chore: change",
    parent,
    remove = [],
  },
) => {
  Object.entries(add).forEach(([path, text]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    git(["add", path]);
  });
  remove.forEach((path) => git(["rm", "--quiet", "--cached", path]));
  const parents = parent === undefined ? "" : `parent ${parent}\n`;
  const tree = git(["write-tree"]);
  return git(
    ["hash-object", "-w", "-t", "commit", "--stdin"],
    `tree ${tree}\n${parents}author ${author}\ncommitter ${noreply}\n\n${message}\n`,
  );
};

/**
 * The problems of a push of `tip` whose remote has `base`.
 * @param {string} root @param {Git} git
 * @param {Readonly<{ base?: string; tip: string }>} push
 */
const pushProblems = (root, git, { base, tip }) => {
  const remote = base === undefined ? [] : ["--not", base];
  const records = git(["rev-list", "--header", tip, ...remote])
    .split("\0")
    .filter((record) => record !== "");
  return outgoingProblems(
    root,
    outgoingObjects(root, { records, tips: [tip] }),
  );
};

/**
 * A fixture repository whose commits and tags the test writes as raw
 * objects, with the identities it chooses.
 * @param {import("node:test").TestContext} context
 */
const fixture = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-outgoing-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  /** @type {Git} */
  const git = (arguments_, input = "") =>
    runIsolatedGit({ arguments: arguments_, cwd: root, input }).trim();
  /** @param {string} target @param {string} message @param {string} [tagger] */
  const tag = (target, message, tagger = noreply) =>
    git(
      ["hash-object", "-w", "-t", "tag", "--stdin"],
      `object ${target}\ntype commit\ntag v1\ntagger ${tagger}\n\n${message}\n`,
    );
  return {
    commit: (/** @type {Change} */ change) => writeCommit(root, git, change),
    git,
    /** @param {string} tip @param {string} [base] */
    problems: (tip, base) =>
      pushProblems(root, git, { tip, ...(base === undefined ? {} : { base }) }),
    tag,
  };
};

void test("refuses a placeholder address as an author, tagger or attribution trailer, masked", (context) => {
  const { commit, problems, tag } = fixture(context);
  const base = commit({ add: { "a.txt": "a\n" } });
  const authored = commit({ author: placeholder, parent: base });
  const coAuthored = commit({
    message: "feat: x\n\nCo-authored-by: Someone <user@example.com>",
    parent: base,
  });
  const signedOff = commit({
    message: "feat: x\n\nSigned-off-by: Someone <user@example.com>",
    parent: base,
  });
  const tagged = tag(base, "release", placeholder);
  assert.deepEqual(problems(authored, base), [
    `${short(authored)} author ${masked} is not a GitHub noreply address`,
  ]);
  assert.deepEqual(problems(coAuthored, base), [
    `${short(coAuthored)} co-authored-by ${masked} is not a GitHub noreply address (message line 3)`,
  ]);
  assert.deepEqual(problems(signedOff, base), [
    `${short(signedOff)} signed-off-by ${masked} is not a GitHub noreply address (message line 3)`,
  ]);
  assert.deepEqual(problems(tagged, base), [
    `tag ${short(tagged)} tagger ${masked} is not a GitHub noreply address`,
  ]);
  assert.deepEqual(problems(base), [], "a noreply author passes");
});

void test("refuses a home path in a commit or tag message and keeps templates", (context) => {
  const { commit, problems, tag } = fixture(context);
  const base = commit({ add: { "a.txt": "a\n" } });
  const home = commit({
    message:
      "fix: x\n\nThe log showed /home/alice/maia/x.\nAnd C:\\Users\\bob\\x.",
    parent: base,
  });
  const mac = tag(base, "release\n\nbuilt in /Users/carol/x");
  const id = short(home);
  assert.deepEqual(problems(home, base), [
    `${id} message line 3 holds a user-home path`,
    `${id} message line 4 holds a user-home path`,
  ]);
  assert.deepEqual(problems(mac, base), [
    `tag ${mac.slice(0, 8)} message line 3 holds a user-home path`,
  ]);
  const templates = commit({
    message:
      "docs: x\n\n/home/<user>/x, /Users/$USER/x, $HOME/x, ~/x,\n/home/runner/work/x and https://example.com/home/x",
    parent: base,
  });
  assert.deepEqual(problems(templates, base), []);
});

void test("refuses a private hostname in a commit message or a draft", (context) => {
  const { commit, problems } = fixture(context);
  const base = commit({ add: { "a.txt": "a\n" } });
  const name = ["db", "internal"].join(".");
  const leaked = commit({
    message: `fix: x\n\nIt failed on https://${name}/v1.\nconfig.internal stays.`,
    parent: base,
  });
  assert.deepEqual(problems(leaked, base), [
    `${short(leaked)} message line 3 holds a private hostname`,
  ]);
  const draft = draftProblems(`Seen at https://${name}/v1.`, withTerms("zeta"));
  assert.deepEqual(draft.problems.slice(0, 1), [
    "draft: line 1 holds a private hostname",
  ]);
});

void test("refuses a planning path that only an intermediate commit holds", (context) => {
  const { commit, problems } = fixture(context);
  const base = commit({ add: { "a.txt": "a\n" } });
  const added = commit({ add: { ".mission/ledger.md": "x\n" }, parent: base });
  const removed = commit({ parent: added, remove: [".mission/ledger.md"] });
  const roadmap = commit({ add: { "ROADMAP.md": "x\n" }, parent: removed });
  assert.deepEqual(problems(removed, base), [
    `${added.slice(0, 8)} adds planning material: changed file 1 (git ${listing} ${added.slice(0, 8)} lists them)`,
  ]);
  assert.equal(problems(roadmap, removed).length, 1);
  assert.deepEqual(problems(roadmap, roadmap), [], "nothing new, nothing sent");
});

void test("refuses a planning path that a push renames in and back out", (context) => {
  const { commit, problems } = fixture(context);
  const base = commit({ add: { "docs/ledger.md": "x\n" } });
  const renamed = commit({
    add: { ".mission/ledger.md": "x\n" },
    parent: base,
    remove: ["docs/ledger.md"],
  });
  const back = commit({
    add: { "docs/ledger.md": "x\n" },
    parent: renamed,
    remove: [".mission/ledger.md"],
  });
  assert.deepEqual(problems(back, base), [
    `${short(renamed)} adds planning material: changed file 1 (git ${listing} ${short(renamed)} lists them)`,
  ]);
});

void test("names a planning file by the number the suggested command lists it at", (context) => {
  const { commit, git, problems } = fixture(context);
  const base = commit({ add: { "README.md": "x\n" } });
  const tip = commit({
    add: { "docs/a.md": "a\n", "roadmap/example.md": "x\n" },
    parent: base,
    remove: ["README.md"],
  });
  const [finding = ""] = problems(tip, base);
  const [, number = "0", command = ""] =
    / changed file (\d+) \(git (.+) lists them\)$/u.exec(finding) ?? [];
  assert.equal(
    git(command.split(" ")).split("\n")[Number(number) - 1],
    "roadmap/example.md",
    "the suggested command lists the planning file at the number given",
  );
});

/** A home path in each spelling the policy decodes. */
const homeSpellings = [
  "/Users/dave/x",
  "C:\\Users\\erin\\x",
  "%2Fhome%2Ffrank%2Fx",
  "%2fUsers%2fgina",
  "\\u002Fhome\\u002Fhal",
  "\\x2FUsers\\x2Fivy",
  "\uFF0Fhome\uFF0Fjade",
  "/ho\u200Bme/kim",
  "/users/lee on a macOS volume",
];

void test("refuses a home path however a message spells it", (context) => {
  const { commit, problems } = fixture(context);
  const spellings = homeSpellings;
  const tip = commit({
    message: ["fix: x", "", ...spellings].join("\n"),
    parent: commit({}),
  });
  assert.deepEqual(
    problems(tip, `${tip}^`),
    spellings.map(
      (_, index) =>
        `${short(tip)} message line ${String(index + 3)} holds a user-home path`,
    ),
  );
  const draft = draftProblems(spellings.join("\n"), withTerms("zeta"));
  assert.deepEqual(draft.problems, [
    ...spellings.map(
      (_, index) => `draft: line ${String(index + 1)} holds a user-home path`,
    ),
    `GEN failed: ${String(spellings.length)} match(es); what matched stays out of the log`,
  ]);
});

void test("refuses a draft that holds a private term without printing it", () => {
  const draft =
    "feat: add a check\n\nSee https://example.com/docs for the details.";
  const { notes, problems } = draftProblems(draft, withTerms("example.com"));
  assert.deepEqual(notes, []);
  assert.equal(problems[0], "draft: line 3");
  assert.ok(problems.every((line) => !line.includes("example")));
});

void test("keeps documentation placeholders in a draft the term list does not name", () => {
  const draft = [
    "Use example.com or user@example.com in prose,",
    "and 192.0.2.1 for an address; $HOME and /home/<user>/ for a path.",
  ].join("\n");
  assert.deepEqual(draftProblems(draft, withTerms("zeta-private-term")), {
    notes: [],
    problems: [],
  });
});

void test("refuses an attribution trailer or home path in a draft without a term list", () => {
  const draft = [
    "fix: a",
    "",
    "Seen in /home/alice/x.",
    "",
    "Co-authored-by: Someone <user@example.com>",
  ].join("\n");
  const unset = draftProblems(draft, withTerms(""));
  assert.deepEqual(unset.notes, []);
  assert.deepEqual(unset.problems, [
    `draft co-authored-by ${masked} is not a GitHub noreply address (message line 5)`,
    "draft: line 3 holds a user-home path",
    "GEN failed: 1 match(es); what matched stays out of the log",
  ]);
  assert.ok(unset.problems.every((line) => !line.includes("alice")));
});

void test("refuses a home path or address in a draft when the term list cannot be read", () => {
  const draft = [
    "fix: a",
    "",
    "Seen in /home/alice/x.",
    "At 10.20.30.40.",
  ].join("\n");
  const { notes, problems } = draftProblems(draft, {
    environment: {
      ["MAIA_GEN_DENYLIST_FILE"]: join(tmpdir(), "maia-no-such-term-list.txt"),
    },
    root: repositoryRoot,
  });
  assert.deepEqual(notes, []);
  assert.deepEqual(problems.slice(0, 2), [
    "draft: line 3 holds a user-home path",
    "draft: line 4 holds a private address",
  ]);
});

/** Credential-shaped values, built at runtime from plainly fake parts. */
const fakeSecrets = {
  aws: `AKIA${"FAKE".repeat(4)}`,
  github: `ghp_${"fake".repeat(9)}`,
  privateKey: ["-----BEGIN", "OPENSSH PRIVATE", "KEY-----"].join(" "),
};

void test("refuses a credential-shaped value in a draft by line and kind, never the value", () => {
  const draft = [
    "fix: a",
    "",
    `Reproduce with GITHUB_TOKEN=${fakeSecrets.github} set.`,
    fakeSecrets.privateKey,
    `The key was ${fakeSecrets.aws}.`,
    "The ghp_ prefix alone is fine.",
  ].join("\n");
  const { notes, problems } = draftProblems(draft, withTerms("zeta"));
  assert.deepEqual(notes, []);
  assert.deepEqual(problems, [
    "draft:3 adds what looks like a GitHub token",
    "draft:4 adds what looks like a private key",
    "draft:5 adds what looks like an AWS access key",
  ]);
  assert.ok(
    problems.every((line) =>
      Object.values(fakeSecrets).every((value) => !line.includes(value)),
    ),
  );
});

void test("pnpm public:check-text reads a draft from standard input and exits 1 on a finding", () => {
  const script = fileURLToPath(new URL("outgoing.mjs", import.meta.url));
  /** @param {string} input @param {string} terms */
  const run = (input, terms) =>
    spawnSync(process.execPath, [script, "-"], {
      encoding: "utf8",
      env: {
        ...process.env,
        ["MAIA_GEN_DENYLIST"]: terms,
        ["MAIA_GEN_DENYLIST_FILE"]: "",
      },
      input,
    });
  const refused = run("Hello example.com", "example.com");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /draft: line 1/u);
  assert.doesNotMatch(refused.stderr + refused.stdout, /example\.com/u);
  const secret = run(`token ${fakeSecrets.github}`, "zeta-private-term");
  assert.equal(secret.status, 1);
  assert.match(secret.stderr, /draft:1 adds what looks like a GitHub token/u);
  assert.doesNotMatch(secret.stderr + secret.stdout, /ghp_fake/u);
  const passed = run("Hello example.com", "zeta-private-term");
  assert.equal(passed.status, 0);
  assert.match(passed.stdout, /the draft may be published/u);
  assert.equal(
    spawnSync(process.execPath, [script], { encoding: "utf8" }).status,
    2,
    "no source",
  );
});

void test("pnpm public:check-text exits 2 and never passes a draft it checked without a term list", () => {
  const script = fileURLToPath(new URL("outgoing.mjs", import.meta.url));
  /** @param {Readonly<Record<string, string>>} list */
  const run = (list) =>
    spawnSync(process.execPath, [script, "-"], {
      encoding: "utf8",
      env: { ...process.env, ...list },
      input: "Hello example.com",
    });
  [
    { ["MAIA_GEN_DENYLIST"]: "", ["MAIA_GEN_DENYLIST_FILE"]: "" },
    {
      ["MAIA_GEN_DENYLIST"]: "",
      ["MAIA_GEN_DENYLIST_FILE"]: join(tmpdir(), "maia-no-such-term-list.txt"),
    },
  ].forEach((list) => {
    const unverified = run(list);
    assert.equal(unverified.status, 2, unverified.stderr);
    assert.match(unverified.stderr, /GEN unverified/u);
    assert.match(unverified.stderr, /MAIA_GEN_DENYLIST_FILE/u);
    assert.doesNotMatch(unverified.stdout, /may be published/u);
  });
});
