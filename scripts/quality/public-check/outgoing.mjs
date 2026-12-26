import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { findSecrets } from "../../hooks/staged-files/staged-guard.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";
import { planningMaterialFindings } from "../ci-guards/planning-material.mjs";
import { runGenericity } from "../genericity/genericity.mjs";
import { privateDataMatcher } from "../genericity/private-data-policy.mjs";

import {
  objectIdentityProblems,
  recordObject,
  splitObject,
} from "./identity.mjs";

/**
 * The public-data rules, each from its own module, on what a push sends (the
 * pre-push hook) and on a pull request draft (`pnpm public:check-text`). A
 * finding names the rule, the commit or tag and a line or file number, never
 * the text that matched.
 */

/**
 * A commit or annotated tag a push sends: `text` is its raw object.
 * @typedef {Readonly<{ kind: "commit" | "tag"; label: string; sha: string; text: string }>} OutgoingObject
 */

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const gitText = (root, arguments_) => {
  const maximumBufferBytes = 64 * 1024 * 1024;
  const run = runRepositoryGit({
    arguments: arguments_,
    cwd: root,
    maximumBufferBytes,
  });
  if (run.status === 0) return run.stdout;
  throw new Error(`git ${arguments_[0] ?? ""} failed: ${run.stderr.trim()}`);
};

/** A tip's annotated tags, nested ones included. @param {string} root @param {string} sha @returns {ReadonlyArray<OutgoingObject>} */
const tagChain = (root, sha) => {
  if (gitText(root, ["cat-file", "-t", sha]).trim() !== "tag") return [];
  const text = gitText(root, ["cat-file", "tag", sha]);
  const target = /^object ([0-9a-f]+)$/mu.exec(text)?.[1];
  return [
    { kind: "tag", label: `tag ${sha.slice(0, 8)}`, sha, text },
    ...(target === undefined ? [] : tagChain(root, target)),
  ];
};

/**
 * The objects a push sends: the commits of its `git rev-list --header`
 * records, and the annotated tags its pushed tips name.
 * @param {string} root
 * @param {Readonly<{ records: ReadonlyArray<string>; tips: ReadonlyArray<string> }>} push
 * @returns {ReadonlyArray<OutgoingObject>}
 */
export const outgoingObjects = (root, { records, tips }) => [
  ...records.map((record) => {
    const { sha, text } = recordObject(record);
    return {
      kind: /** @type {const} */ ("commit"),
      label: sha.slice(0, 8),
      sha,
      text,
    };
  }),
  ...new Map(
    tips.flatMap((tip) => tagChain(root, tip)).map((tag) => [tag.sha, tag]),
  ).values(),
];

/** The shared policy without terms: the genericity step owns the term list. */
const locationMatches = privateDataMatcher();

/**
 * A message's user-home paths, private addresses and hostnames, by line and
 * class.
 * @param {string} label @param {string} message
 */
const locationProblems = (label, message) =>
  locationMatches(message).map(
    ({ kind, line }) => `${label} message line ${String(line)} holds a ${kind}`,
  );

const changedFiles =
  "diff-tree -r -z --no-commit-id --name-only --root -m --first-parent --diff-filter=d --no-renames".split(
    " ",
  );

/**
 * Planning files a commit adds against its first parent (the host keeps it
 * after a squash), named by their place in the listing the finding names:
 * the same read, so the number always matches. Names can be private.
 * @param {string} root @param {OutgoingObject} commit
 */
const planningProblems = (root, { label, sha }) => {
  const listing = changedFiles.filter((option) => option !== "-z").join(" ");
  return gitText(root, [...changedFiles, sha])
    .split("\0")
    .filter((path) => path !== "")
    .flatMap((path, index) =>
      planningMaterialFindings([path]).length === 0
        ? []
        : [
            `${label} adds planning material: changed file ${String(index + 1)} (git ${listing} ${label} lists them)`,
          ],
    );
};

/** @param {string} root @param {ReadonlyArray<OutgoingObject>} objects @returns {ReadonlyArray<string>} */
export const outgoingProblems = (root, objects) =>
  objects.flatMap((object) => [
    ...objectIdentityProblems(object.label, object.text),
    ...locationProblems(object.label, splitObject(object.text).message),
    ...(object.kind === "commit" ? planningProblems(root, object) : []),
  ]);

/**
 * A draft's problems, and the term scan's note without a term list. The
 * genericity scan applies the whole shared policy to the draft, and the
 * staged guard's patterns name each credential-shaped line by its kind.
 * @param {string} text
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; root: string }>} context
 * @returns {Readonly<{ notes: ReadonlyArray<string>; problems: ReadonlyArray<string> }>}
 */
export const draftProblems = (text, context) => {
  const terms = runGenericity(
    { paths: [], texts: [{ label: "draft", text }] },
    context,
  );
  return {
    notes: terms.status === "unverified" ? terms.lines : [],
    problems: [
      ...objectIdentityProblems("draft", `\n\n${text}`),
      ...findSecrets(
        text.split("\n").map((line, index) => ({
          line: index + 1,
          path: "draft",
          text: line,
        })),
      ),
      ...(terms.status === "failed" ? terms.lines : []),
    ],
  };
};

if (isDirectRun(import.meta.url)) {
  const [source, ...rest] = process.argv.slice(2);
  if (source === undefined || rest.length > 0) {
    console.error("Usage: pnpm public:check-text <file|->");
    process.exitCode = 2;
  } else {
    const { notes, problems } = draftProblems(
      readFileSync(source === "-" ? 0 : source, "utf8"),
      { environment: process.env, root: repositoryRoot },
    );
    notes.forEach((note) => {
      console.warn(`public:check-text: ${note}`);
    });
    if (problems.length === 0 && notes.length > 0) {
      // Without a term list no rule read the private terms: exit 2, as the
      // genericity scan does, and never call the draft publishable.
      console.error(
        "public:check-text: unverified; name the term list in MAIA_GEN_DENYLIST_FILE and check again",
      );
      process.exitCode = 2;
    } else if (problems.length === 0) {
      console.info("public:check-text: the draft may be published");
    } else {
      problems.forEach((problem) => {
        console.error(`  ${problem}`);
      });
      console.error(
        "public:check-text: remove each finding above from the draft",
      );
      process.exitCode = 1;
    }
  }
}
