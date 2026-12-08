import console from "node:console";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import {
  candidateFiles,
  LANDED_STEPS,
  readText,
  rewrite,
  runnableProblem,
} from "../quality/vocabulary.mjs";

import { isDirectRun, repositoryRoot } from "./environment.mjs";

/**
 * Applies one step of the Workspace vocabulary rename to the tracked files:
 * `node scripts/dev/vocabulary-codemod.mjs --step 1 [--dry-run] [path ...]`.
 * The rules, allow-list and landed steps live in scripts/quality/vocabulary.mjs.
 * A step runs after every earlier step landed and before any later one, and
 * running it twice changes nothing the second time. It renames text: folders
 * and files move with `git mv`, and the slice that lands the step edits what
 * the rules miss by hand.
 *
 * @typedef {import("../quality/vocabulary.mjs").Step} Step
 */

/**
 * @param {Readonly<{ dryRun?: boolean; landed?: ReadonlyArray<Step>; paths?: ReadonlyArray<string>; root: string; step: Step }>} options
 * @returns {Array<Readonly<{ changes: number; path: string }>>} The files the step changes.
 */
export const runCodemod = ({
  dryRun = false,
  landed = LANDED_STEPS,
  paths = [],
  root,
  step,
}) => {
  const problem = runnableProblem(step, landed);
  if (problem !== "") throw new Error(problem);
  return candidateFiles(root)
    .filter(
      (path) =>
        paths.length === 0 ||
        paths.some(
          (prefix) =>
            path === prefix ||
            path.startsWith(`${prefix.replace(/\/$/u, "")}/`),
        ),
    )
    .flatMap((path) => {
      const text = readText(root, path);
      const result = rewrite(text, step);
      if (result.text === text) return [];
      if (!dryRun) writeFileSync(resolve(root, path), result.text);
      return [{ changes: result.changes.length, path }];
    });
};

/** @param {Step} step @param {boolean} dryRun @param {ReadonlyArray<string>} paths */
const main = (step, dryRun, paths) => {
  try {
    const files = runCodemod({ dryRun, paths, root: repositoryRoot, step });
    files.forEach(({ changes, path }) => {
      console.log(`${path}: ${String(changes)} rename(s)`);
    });
    const verb = dryRun ? "would change" : "changed";
    console.log(
      `Vocabulary step ${String(step)} ${verb} ${String(files.length)} file(s).`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
};

if (isDirectRun(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { "dry-run": { type: "boolean" }, step: { type: "string" } },
  });
  const step = Number(values.step);
  if (step === 1 || step === 2 || step === 3)
    main(step, values["dry-run"] === true, positionals);
  else {
    console.error(
      "Usage: vocabulary-codemod.mjs --step 1|2|3 [--dry-run] [path ...]",
    );
    process.exitCode = 2;
  }
}
