import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../../lib/process.mjs";
import { outgoingObjects, outgoingProblems } from "../outgoing.mjs";

/**
 * Every value here is plainly fake: `example.com` is the synthetic private
 * term, `1+tooling` a made-up account and the home folders made-up names.
 */
const noreply = "Tooling <1+tooling@users.noreply.github.com> 1790000000 +0000";
export const placeholder = "Tooling <user@example.com> 1790000000 +0000";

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
export const fixture = (context) => {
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
