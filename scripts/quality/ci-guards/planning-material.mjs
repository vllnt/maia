import { execFileSync } from "node:child_process";

import { repositoryRoot } from "../../dev/environment.mjs";

/**
 * Planning material stays outside the public repository: the repository holds
 * shipped code and the documentation of shipped behaviour, and a slice's
 * status lives in its pull request. This check fails on any tracked path that
 * is a roadmap, a mission or definition-of-done ledger, the repository's own
 * `.maia/` project folder, or a brainstorm, proposal, plan or notes document.
 * Code files keep their names: `plan.ts` names a module, not a plan.
 */

/** Root folders of private planning. */
const PLANNING_FOLDERS = [".maia/", ".mission/", "roadmap/"];

/** A folder anywhere whose name says it holds planning documents. */
const PLANNING_FOLDER_NAME =
  /(?:^|\/)(?:brainstorms?|ideas|plans|proposals|\.planning)\//iu;

/** A document whose name marks planning rather than documentation. */
const PLANNING_DOCUMENT_NAME =
  /(?:^|\/)(?:roadmap|brainstorm(?:ing)?|ideas|proposals?|plans?|dod|todo|notes|scratch)(?:[-_.][^/]*)?\.(?:md|mdx|txt)$/iu;

const FIX =
  "planning material stays outside the public repository; keep it in private notes, run `git rm --cached` on it, and put a slice's status in its pull request";

/**
 * Pure: one finding for each path that is planning material.
 * @param {ReadonlyArray<string>} paths repository-relative paths, `/`-separated
 * @returns {ReadonlyArray<string>}
 */
export const planningMaterialFindings = (paths) =>
  paths
    .filter(
      (path) =>
        PLANNING_FOLDERS.some((folder) => path.startsWith(folder)) ||
        PLANNING_FOLDER_NAME.test(path) ||
        PLANNING_DOCUMENT_NAME.test(path),
    )
    .map((path) => `${path}: [planning-material] ${FIX}`);

/**
 * The findings for the paths Git tracks in `root`.
 * @param {Readonly<{ root?: string }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkPlanningMaterial = ({ root = repositoryRoot } = {}) =>
  planningMaterialFindings(
    execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
      .split("\0")
      .filter((path) => path.length > 0),
  );
