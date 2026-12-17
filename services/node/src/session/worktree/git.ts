import { Effect, Option } from "effect";

import {
  type GitNetworkAccess,
  repositoryInspectorInternals,
} from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type {
  ProcessResourceManagerService,
  ProcessResourceOwner,
} from "../../runtime/process/resource/contract/index.js";

/** Git for one coding Session, under the Node's hardened Git runner. */
export type SessionGit = {
  /** Pins a worktree's Git directory; Git then never reads its `.git` file. */
  readonly gitDirectory?: string;
  readonly manager: ProcessResourceManagerService;
  /** Where new objects go instead of the repository: a Node-private store that borrows its objects. */
  readonly objectDirectory?: string;
  readonly owner: ProcessResourceOwner & { readonly kind: "git-inspection" };
};

type GitInput = {
  readonly args: readonly string[];
  readonly indexFile?: string;
  readonly maximumOutputBytes?: number;
  /** A push: HTTPS to one code host through its credential helper. */
  readonly network?: GitNetworkAccess;
  readonly rootPath: string;
};

const REVISION_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

export const runGit = (context: SessionGit, input: GitInput) =>
  repositoryInspectorInternals.runManagedGitProcessResult(context.manager, {
    ...input,
    ...(context.gitDirectory === undefined
      ? {}
      : { gitDirectory: context.gitDirectory }),
    ...(context.objectDirectory === undefined
      ? {}
      : { objectDirectory: context.objectDirectory }),
    owner: context.owner,
    ...repositoryInspectorInternals.managedGitTarget(),
  });

type GitResult = Effect.Success<ReturnType<typeof runGit>>;

export const exitCode = (result: GitResult): number | undefined =>
  result.exit.state === "exited" && typeof result.exit.signal !== "string"
    ? (result.exit.code ?? undefined)
    : undefined;

const gitFailed = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("repository_invalid", message);

export const requireGit = (
  context: SessionGit,
  input: GitInput,
  message: string,
): Effect.Effect<string, NodeRuntimeError> =>
  runGit(context, input).pipe(
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? Effect.succeed(result.stdout)
        : Effect.fail(gitFailed(message)),
    ),
  );

export const requireRevision = (
  output: string,
  message: string,
): Effect.Effect<string, NodeRuntimeError> => {
  const revision = output.trim();
  return REVISION_PATTERN.test(revision)
    ? Effect.succeed(revision)
    : Effect.fail(gitFailed(message));
};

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
const ignoredIn = (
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

/**
 * The whole worktree except the files the Project copied in, such as `.env`:
 * they never reach the branch or the diff, even where the worktree's own
 * ignore rules miss them.
 */
export const worktreePathspec = (
  excluded: readonly string[],
): readonly string[] => [
  "--",
  ".",
  ...excluded.map((path) => `:(exclude,literal)${path}`),
];

/** Maia's own commit: its identity, no signing, no hooks. */
const SNAPSHOT_COMMIT = [
  "-c",
  "user.name=Maia",
  "-c",
  "user.email=maia@localhost",
  "-c",
  "commit.gpgsign=false",
  "commit",
  "--quiet",
  "--no-verify",
  "-m",
] as const;

export const requireSessionBranch = (
  context: SessionGit,
  input: { readonly branch: string; readonly rootPath: string },
) =>
  requireGit(
    context,
    { args: ["symbolic-ref", "--quiet", "HEAD"], rootPath: input.rootPath },
    "The worktree is not on its branch.",
  ).pipe(
    Effect.filterOrFail(
      (head) => head.trim() === `refs/heads/${input.branch}`,
      () => gitFailed("The worktree is not on its Session branch."),
    ),
  );

const STATUS_ARGUMENTS = [
  "status",
  "--porcelain=v1",
  "-z",
  "--untracked-files=all",
  "--ignore-submodules=none",
] as const;

const commitEverything = (
  context: SessionGit,
  input: {
    readonly excluded: readonly string[];
    readonly message: string;
    readonly rootPath: string;
  },
) =>
  requireGit(
    context,
    {
      args: ["add", "--all", ...worktreePathspec(input.excluded)],
      rootPath: input.rootPath,
    },
    "Git could not stage the worktree snapshot.",
  ).pipe(
    Effect.andThen(
      requireGit(
        context,
        {
          args: [...SNAPSHOT_COMMIT, input.message],
          rootPath: input.rootPath,
        },
        "Git could not commit the worktree snapshot.",
      ),
    ),
  );

const branchTip = (context: SessionGit, rootPath: string) =>
  requireGit(
    context,
    { args: ["rev-parse", "--verify", "HEAD"], rootPath },
    "Git could not read the branch tip.",
  ).pipe(
    Effect.flatMap((output) =>
      requireRevision(output, "Git returned an invalid branch tip."),
    ),
  );

/**
 * Whether the branch tip is this Session's own snapshot, so a retried
 * archive after a crash still reports the commit it made.
 */
const headIsSnapshot = (
  context: SessionGit,
  rootPath: string,
  message: string,
): Effect.Effect<boolean, NodeRuntimeError> =>
  requireGit(
    context,
    { args: ["log", "-1", "--format=%an%x00%ae%x00%s", "HEAD"], rootPath },
    "Git could not read the branch tip.",
  ).pipe(
    Effect.map((line) => line.trimEnd() === `Maia\0maia@localhost\0${message}`),
  );

/**
 * Commits every uncommitted, non-ignored change of a stopped coding Session to
 * its own branch, so archive keeps the work; answers the branch tip.
 */
export const snapshotWorktree = Effect.fn("SessionWorktree.snapshot")(
  function* (
    context: SessionGit,
    input: {
      readonly branch: string;
      readonly excluded: readonly string[];
      readonly message: string;
      readonly rootPath: string;
    },
  ) {
    yield* requireSessionBranch(context, input);
    const status = yield* requireGit(
      context,
      {
        args: [...STATUS_ARGUMENTS, ...worktreePathspec(input.excluded)],
        rootPath: input.rootPath,
      },
      "Git could not read the worktree status.",
    );
    const dirty = status.length > 0;
    if (dirty) yield* commitEverything(context, input);
    const committed =
      dirty || (yield* headIsSnapshot(context, input.rootPath, input.message));
    return {
      branchRevision: yield* branchTip(context, input.rootPath),
      snapshot: committed ? ("committed" as const) : ("clean" as const),
    };
  },
);

export type DiffFile = {
  readonly deletions?: number;
  readonly insertions?: number;
  readonly path: string;
  readonly previousPath?: string;
  readonly status:
    "added" | "copied" | "deleted" | "modified" | "renamed" | "type_changed";
};

const statusNames = new Map<string, DiffFile["status"]>([
  ["A", "added"],
  ["C", "copied"],
  ["D", "deleted"],
  ["M", "modified"],
  ["R", "renamed"],
  ["T", "type_changed"],
]);

type NameStatus = Pick<DiffFile, "path" | "previousPath" | "status">;

const nameStatusAt = (
  tokens: readonly string[],
  index: number,
): { readonly entry?: NameStatus; readonly next: number } => {
  const code = tokens[index]?.charAt(0) ?? "";
  const status = statusNames.get(code);
  const paired = code === "R" || code === "C";
  const first = tokens[index + 1];
  const second = paired ? tokens[index + 2] : undefined;
  const next = index + (paired ? 3 : 2);
  if (status === undefined || first === undefined) return { next };
  return {
    entry:
      second === undefined
        ? { path: first, status }
        : { path: second, previousPath: first, status },
    next,
  };
};

type EntryReader<TEntry> = (
  tokens: readonly string[],
  index: number,
) => { readonly entry?: TEntry; readonly next: number };

/** Walks NUL-separated Git output entry by entry. */
const collectEntries = <TEntry>(
  tokens: readonly string[],
  read: EntryReader<TEntry>,
): readonly TEntry[] => {
  const walk = (
    index: number,
    entries: readonly TEntry[],
  ): readonly TEntry[] => {
    if (index >= tokens.length - 1) return entries;
    const { entry, next } = read(tokens, index);
    return walk(next, entry === undefined ? entries : [...entries, entry]);
  };
  return walk(0, []);
};

/** `--name-status -z -M`: a status token, then one path or two for R and C. */
export const parseNameStatus = (output: string): readonly NameStatus[] =>
  collectEntries(output.split("\0"), nameStatusAt);

type LineCounts = Pick<DiffFile, "deletions" | "insertions">;

const lineCounts = (insertions: string, deletions: string): LineCounts =>
  /^\d+$/u.test(insertions) && /^\d+$/u.test(deletions)
    ? { deletions: Number(deletions), insertions: Number(insertions) }
    : {};

const numstatAt = (
  tokens: readonly string[],
  index: number,
): {
  readonly entry?: readonly [string, LineCounts];
  readonly next: number;
} => {
  const [insertions = "", deletions = "", path = ""] = (
    tokens[index] ?? ""
  ).split("\t");
  const renamed = path === "";
  const target = renamed ? tokens[index + 2] : path;
  const next = index + (renamed ? 3 : 1);
  return target === undefined
    ? { next }
    : { entry: [target, lineCounts(insertions, deletions)], next };
};

/**
 * `--numstat -z -M`: `added\tdeleted\tpath`, or `added\tdeleted\t` then the
 * old and new paths of a rename; binary files count `-`.
 */
export const parseNumstat = (output: string): ReadonlyMap<string, LineCounts> =>
  new Map(collectEntries(output.split("\0"), numstatAt));

const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "-M"];

/** Where a diff reads: the live worktree through a private index, or two commits. */
export type DiffSource =
  | {
      readonly baseRevision: string;
      /** Paths the private index never stages. */
      readonly excluded: readonly string[];
      readonly gitDirectory: string;
      readonly indexFile: string;
      /** The private index starts as a copy of the worktree's own. */
      readonly indexSeeded: boolean;
      readonly kind: "worktree";
      readonly rootPath: string;
    }
  | {
      readonly baseRevision: string;
      readonly branchRevision: string;
      readonly kind: "commits";
      readonly rootPath: string;
    };

/** A live worktree's Git runs pinned to its own Git directory. */
const contextFor = (context: SessionGit, source: DiffSource): SessionGit =>
  source.kind === "worktree"
    ? { ...context, gitDirectory: source.gitDirectory }
    : context;

const diffArguments = (
  source: DiffSource,
  format: readonly string[],
): readonly string[] =>
  source.kind === "worktree"
    ? ["diff", "--cached", ...DIFF_FLAGS, ...format, source.baseRevision]
    : [
        "diff",
        ...DIFF_FLAGS,
        ...format,
        source.baseRevision,
        source.branchRevision,
      ];

const diffInput = (
  source: DiffSource,
  arguments_: readonly string[],
): GitInput => ({
  args: arguments_,
  ...(source.kind === "worktree" ? { indexFile: source.indexFile } : {}),
  rootPath: source.rootPath,
});

/**
 * The excluded paths the private index tracks or Git does not ignore. Git
 * refuses an exclusion that names an untracked, ignored file, and `add
 * --all` leaves such a file out on its own.
 */
const exclusionsFor = (
  context: SessionGit,
  source: Extract<DiffSource, { readonly kind: "worktree" }>,
) =>
  Effect.filter(source.excluded, (path) =>
    ignoredIn(
      context,
      { indexFile: source.indexFile, rootPath: source.rootPath },
      path,
    ).pipe(Effect.map((ignored) => !ignored)),
  );

/**
 * Stages the live worktree, untracked files included, into a private index
 * that leaves the worktree's own index untouched.
 */
const stagePrivateIndex = Effect.fn("SessionWorktree.stagePrivateIndex")(
  function* (
    context: SessionGit,
    source: Extract<DiffSource, { readonly kind: "worktree" }>,
  ) {
    if (!source.indexSeeded)
      yield* requireGit(
        context,
        diffInput(source, ["read-tree", "HEAD"]),
        "Git could not read the worktree head.",
      );
    const excluded = yield* exclusionsFor(context, source);
    yield* requireGit(
      context,
      diffInput(source, ["add", "--all", ...worktreePathspec(excluded)]),
      "Git could not stage the worktree for the diff.",
    );
  },
);

/** The files a coding Session changed against its base, with line counts. */
export const diffFiles = Effect.fn("SessionWorktree.diffFiles")(function* (
  outer: SessionGit,
  source: DiffSource,
) {
  const context = contextFor(outer, source);
  if (source.kind === "worktree") yield* stagePrivateIndex(context, source);
  const names = yield* requireGit(
    context,
    diffInput(source, diffArguments(source, ["--name-status", "-z"])),
    "Git could not list the changed files.",
  );
  const counts = parseNumstat(
    yield* requireGit(
      context,
      diffInput(source, diffArguments(source, ["--numstat", "-z"])),
      "Git could not count the changed lines.",
    ),
  );
  return parseNameStatus(names).map((entry): DiffFile => ({
    ...entry,
    ...counts.get(entry.path),
  }));
});

/**
 * The patch, or none when Git cannot produce it within the bound the Node
 * reads at once; the file list stays exact either way.
 */
export const diffPatch = (
  context: SessionGit,
  source: DiffSource,
  maximumOutputBytes: number,
): Effect.Effect<Option.Option<string>, NodeRuntimeError> =>
  runGit(contextFor(context, source), {
    ...diffInput(source, diffArguments(source, [])),
    maximumOutputBytes,
  }).pipe(
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? Effect.succeed(Option.some(result.stdout))
        : Effect.fail(gitFailed("Git could not produce the patch.")),
    ),
    Effect.catchIf(
      (error) => error.code === "repository_invalid",
      () => Effect.succeed(Option.none<string>()),
    ),
  );
