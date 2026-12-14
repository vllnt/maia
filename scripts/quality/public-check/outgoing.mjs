import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";
import { homePathLines, runGenericity } from "../genericity.mjs";
import { planningMaterialFindings } from "../planning-material.mjs";

import {
  objectIdentityProblems,
  recordObject,
  splitObject,
} from "./identity.mjs";

/**
 * The public-data rules for what leaves this machine, run before it does: on
 * the commits and annotated tags a push sends (the pre-push hook) and on a
 * pull request title, description or comment draft
 * (`pnpm public:check-text <file|->`). Each rule is the one CI and
 * `pnpm public:check` run, from its own module: the identity rules
 * (identity.mjs), a user-home path in a message (genericity.mjs), a planning
 * path any commit adds, an intermediate one included (planning-material.mjs),
 * and the private terms of the genericity check once a term list names them. A
 * finding names the rule, the commit or tag and a line or file number; it
 * never prints the text that matched.
 */

/**
 * A commit or annotated tag a push sends: `text` is its raw object.
 * @typedef {Readonly<{ kind: "commit" | "tag"; label: string; sha: string; text: string }>} OutgoingObject
 */

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const gitText = (root, arguments_) => {
  const run = runRepositoryGit({
    arguments: arguments_,
    cwd: root,
    maximumBufferBytes: 64 * 1024 * 1024,
  });
  if (run.status !== 0) {
    throw new Error(`git ${arguments_.join(" ")} failed: ${run.stderr.trim()}`);
  }
  return run.stdout;
};

/**
 * The annotated tags a pushed tip names, a tag of a tag included.
 * @param {string} root @param {string} sha
 * @returns {ReadonlyArray<OutgoingObject>}
 */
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

/** @param {string} label @param {string} message */
const homePathProblems = (label, message) =>
  homePathLines(message).map(
    (line) => `${label} message line ${String(line)} holds a user-home path`,
  );

/**
 * The files a commit adds or changes against its first parent, which stay
 * readable on the host after a squash merge drops the commit from `main`.
 * A path prints as its place in the list: a planning folder's file names can
 * hold private names.
 * @param {string} root @param {OutgoingObject} commit
 */
const planningProblems = (root, { label, sha }) =>
  gitText(root, [
    "diff-tree",
    "-r",
    "-z",
    "--no-commit-id",
    "--name-only",
    "--root",
    "-m",
    "--first-parent",
    "--diff-filter=d",
    "--no-renames",
    sha,
  ])
    .split("\0")
    .filter((path) => path !== "")
    .flatMap((path, index) =>
      planningMaterialFindings([path]).length === 0
        ? []
        : [
            `${label} adds planning material: changed file ${String(index + 1)} (git show --stat ${label} lists them)`,
          ],
    );

/**
 * The public-data problems of the objects a push sends. None needs a term
 * list.
 * @param {string} root @param {ReadonlyArray<OutgoingObject>} objects
 * @returns {ReadonlyArray<string>}
 */
export const outgoingProblems = (root, objects) =>
  objects.flatMap((object) => [
    ...objectIdentityProblems(object.label, object.text),
    ...homePathProblems(object.label, splitObject(object.text).message),
    ...(object.kind === "commit" ? planningProblems(root, object) : []),
  ]);

/**
 * The public-data problems of a draft, and the genericity scan's note when
 * no term list exists: the other rules run all the same.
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
      ...homePathProblems("draft", text),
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
    if (problems.length === 0) {
      console.info("public:check-text: the draft may be published");
    } else {
      console.error(
        [
          ...problems.map((problem) => `  ${problem}`),
          "public:check-text: remove each finding above from the draft; the log never prints the text that matched",
        ].join("\n"),
      );
      process.exitCode = 1;
    }
  }
}
