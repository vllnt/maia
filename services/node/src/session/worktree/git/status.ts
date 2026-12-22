import { Effect, Option } from "effect";

import { repositoryInspectorInternals } from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  exitCode,
  gitFailed,
  type GitInput,
  requireGit,
  requireRevision,
  runGit,
  type SessionGit,
} from "./run.js";

/**
 * The commit a base ref names in the registered repository. The ref grammar
 * the protocol admits cannot start an option; `--end-of-options` keeps it so.
 */
export const resolveBaseRevision = (
  context: SessionGit,
  rootPath: string,
  baseRef: string,
): Effect.Effect<string, NodeRuntimeError> =>
  runGit(context, {
    args: [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${baseRef}^{commit}`,
    ],
    rootPath,
  }).pipe(
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? requireRevision(result.stdout, "Git returned an invalid revision.")
        : Effect.fail(
            makeNodeRuntimeError(
              "configuration_invalid",
              `The base ref ${baseRef} does not name a commit in the repository.`,
            ),
          ),
    ),
  );

/**
 * The worktree's status as the repository inspector reads it, so "dirty"
 * has one meaning across the Node.
 */
export const statusSnapshot = (
  context: SessionGit,
  rootPath: string,
): Effect.Effect<
  Effect.Success<
    ReturnType<typeof repositoryInspectorInternals.decodeRepositorySnapshot>
  >,
  NodeRuntimeError
> =>
  requireGit(
    context,
    { args: repositoryInspectorInternals.statusGitArguments, rootPath },
    "Git could not read the worktree status.",
  ).pipe(Effect.flatMap(repositoryInspectorInternals.decodeRepositorySnapshot));

/** HEAD's commits ahead of and behind a revision: `rev-list --left-right --count`. */
const aheadBehind = (context: SessionGit, rootPath: string, revision: string) =>
  requireGit(
    context,
    {
      args: ["rev-list", "--left-right", "--count", `${revision}...HEAD`],
      rootPath,
    },
    "Git could not count the commits against the base.",
  ).pipe(
    Effect.flatMap((output) => {
      const counts = /^(\d+)\s+(\d+)$/u.exec(output.trim());
      return counts === null
        ? Effect.fail(gitFailed("Git returned invalid commit counts."))
        : Effect.succeed({
            ahead: Number(counts[2]),
            baseRevision: revision,
            behind: Number(counts[1]),
          });
    }),
  );

/**
 * The commit `baseRef` names now and the commits HEAD is ahead of and behind
 * it; none when the ref no longer names a commit.
 */
export const countAgainstBase = (
  context: SessionGit,
  rootPath: string,
  baseRef: string,
) =>
  resolveBaseRevision(context, rootPath, baseRef).pipe(
    Effect.flatMap((revision) => aheadBehind(context, rootPath, revision)),
    Effect.map(Option.some),
    Effect.catchIf(
      (error) => error.code === "configuration_invalid",
      () => Effect.succeed(Option.none()),
    ),
  );

/** One ref a line, fields NUL-separated; `checkout/branches.ts` reads them back. */
const BRANCH_FORMAT = [
  "%(refname)",
  "%(objectname)",
  "%(committerdate:unix)",
  "%(upstream:short)",
  "%(upstream:remotename)",
  "%(HEAD)",
  "%(symref)",
].join("%00");

/** The checkout's branch refs under the prefixes, as they are: Git never fetches here. */
export const listBranchReferences = (
  context: SessionGit,
  input: {
    readonly maximumOutputBytes: number;
    readonly prefixes: readonly string[];
    readonly rootPath: string;
  },
): Effect.Effect<string, NodeRuntimeError> =>
  requireGit(
    context,
    {
      args: ["for-each-ref", `--format=${BRANCH_FORMAT}`, ...input.prefixes],
      maximumOutputBytes: input.maximumOutputBytes,
      rootPath: input.rootPath,
    },
    "Git could not list the branches.",
  );

/**
 * Each remote's configured URL, `remote.<name>.url` then a newline then the
 * URL, entries NUL-separated; empty when the checkout has no remote. The
 * URL may carry credentials: it never leaves the Node or reaches an error.
 */
export const remoteUrls = (
  context: SessionGit,
  rootPath: string,
): Effect.Effect<string, NodeRuntimeError> =>
  runGit(context, {
    args: ["config", "--null", "--get-regexp", "^remote\\..*\\.url$"],
    rootPath,
  }).pipe(
    Effect.flatMap((result) => {
      const code = exitCode(result);
      if (code === 0) return Effect.succeed(result.stdout);
      return code === 1
        ? Effect.succeed("")
        : Effect.fail(gitFailed("Git could not read the remotes."));
    }),
  );

/** Whether a commit already holds this path, which a copy would clash with. */
export const existsAtRevision = (
  context: SessionGit,
  input: {
    readonly path: string;
    readonly revision: string;
    readonly rootPath: string;
  },
): Effect.Effect<boolean, NodeRuntimeError> =>
  runGit(context, {
    args: ["cat-file", "-e", `${input.revision}:${input.path}`],
    rootPath: input.rootPath,
  }).pipe(Effect.map((result) => exitCode(result) === 0));

/** Whether Git ignores this path, untracked in the given index or the worktree's own. */
export const ignoredIn = (
  context: SessionGit,
  where: Pick<GitInput, "indexFile" | "rootPath">,
  relativePath: string,
): Effect.Effect<boolean, NodeRuntimeError> =>
  runGit(context, {
    ...where,
    args: ["check-ignore", "--quiet", "--", relativePath],
  }).pipe(
    Effect.flatMap((result) => {
      const code = exitCode(result);
      if (code === 0) return Effect.succeed(true);
      return code === 1
        ? Effect.succeed(false)
        : Effect.fail(gitFailed("Git could not check an ignored path."));
    }),
  );

/** Whether Git ignores this untracked path in the canonical checkout. */
export const isIgnoredPath = (
  context: SessionGit,
  rootPath: string,
  relativePath: string,
): Effect.Effect<boolean, NodeRuntimeError> =>
  ignoredIn(context, { rootPath }, relativePath);

/**
 * Every configuration entry Git applies in the worktree, includes resolved,
 * each preceded by its scope, NUL-separated (`git config --show-scope
 * --null --list`).
 */
export const repositoryConfigList = (
  context: SessionGit,
  rootPath: string,
): Effect.Effect<string, NodeRuntimeError> =>
  requireGit(
    context,
    {
      args: ["config", "--show-scope", "--includes", "--null", "--list"],
      rootPath,
    },
    "Git could not read the repository configuration.",
  );

/**
 * One configuration file's own entries, `include` directives not followed,
 * NUL-separated (`git config --file <file> --no-includes --null --list`).
 */
export const configFileList = (
  context: SessionGit,
  input: { readonly file: string; readonly rootPath: string },
): Effect.Effect<string, NodeRuntimeError> =>
  requireGit(
    context,
    {
      args: [
        "config",
        "--file",
        input.file,
        "--no-includes",
        "--null",
        "--list",
      ],
      rootPath: input.rootPath,
    },
    "Git could not read a configuration file.",
  );
