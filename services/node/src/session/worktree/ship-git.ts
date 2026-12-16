import { Effect, Option, type Scope } from "effect";

import type { GitNetworkAccess } from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { detectCodeHost, parseRemoteUrls } from "./checkout/index.js";
import {
  type DiffFile,
  diffFiles,
  exitCode,
  remoteUrls,
  requireGit,
  requireRevision,
  runGit,
  type SessionGit,
} from "./git.js";

/** The largest pull request template the Node reads, in bytes. */
const MAX_TEMPLATE_BYTES = 32 * 1024;

/**
 * Where a repository keeps its pull request template, in the order the code
 * host looks. The Node reads each from HEAD's tree, never from the
 * worktree's files, so a link in the worktree reaches nothing outside it.
 */
const TEMPLATE_PATHS = [
  ".github/pull_request_template.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "pull_request_template.md",
  "PULL_REQUEST_TEMPLATE.md",
  "docs/pull_request_template.md",
  "docs/PULL_REQUEST_TEMPLATE.md",
] as const;

/**
 * A coding Session's worktree as a ship would publish it, read without the
 * network. `tree` is the snapshot a commit would hold, staged through a
 * private index (the files the Project copied in stay out); it equals
 * `headTree` when there is nothing to commit. `remoteRevision` is the branch
 * on the code host as of the last fetch or ship; `ahead` and `behind` count
 * against it, or `ahead` counts the commits no remote-tracking branch holds
 * when the code host has no such branch yet.
 */
export type ShipSnapshot = {
  readonly ahead: number;
  readonly behind: number;
  readonly branch: string;
  readonly files: readonly DiffFile[];
  readonly headRevision: string;
  readonly headTree: string;
  /** HEAD's first parent, which a retry finds its own commit by; none for a root commit. */
  readonly parentRevision?: string;
  /** The remote the Node read the code host from, whose tracking branch a push moves. */
  readonly remote: string;
  readonly remoteRevision?: string;
  /** `owner/name` on github.com; absent for any other code host or none. */
  readonly repository?: string;
  readonly sessionId: string;
  readonly template?: string;
  readonly tree: string;
};

/** An active coding Session's live worktree, on its own branch, and the Git that runs there. */
export type ShipWorktree = {
  readonly branch: string;
  /** The paths a commit leaves out: what the Project copied in and the Skills Maia placed. */
  readonly excluded: Effect.Effect<readonly string[], NodeRuntimeError>;
  readonly git: SessionGit;
  readonly gitDirectory: string;
  readonly rootPath: string;
  readonly workspaceId: string;
};

/**
 * What a ship reads through the Session worktree service: the live worktree,
 * refused when archived or off its branch, and a private index file path,
 * removed when the read's scope closes. The service passes it in, so this
 * module imports none of the service's own files.
 */
export type ShipWorktreeAccess = {
  readonly index: () => Effect.Effect<string, NodeRuntimeError, Scope.Scope>;
  readonly live: (
    sessionId: string,
  ) => Effect.Effect<ShipWorktree, NodeRuntimeError>;
};

type Live = ShipWorktree;

/** Git's answer as one revision, or the refusal `message` names. */
const gitRevision = (
  live: Live,
  arguments_: readonly string[],
  message: string,
) =>
  requireGit(
    live.git,
    { args: arguments_, rootPath: live.rootPath },
    message,
  ).pipe(Effect.flatMap((output) => requireRevision(output, message)));

/** A ref's commit, or none when the ref does not exist. */
const optionalRevision = (live: Live, ref: string) =>
  runGit(live.git, {
    args: ["rev-parse", "--verify", "--quiet", "--end-of-options", ref],
    rootPath: live.rootPath,
  }).pipe(
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? requireRevision(
            result.stdout,
            "Git returned an invalid revision.",
          ).pipe(Effect.map(Option.some))
        : Effect.succeed(Option.none<string>()),
    ),
  );

const countCommits = (live: Live, range: readonly string[]) =>
  requireGit(
    live.git,
    { args: ["rev-list", "--count", ...range], rootPath: live.rootPath },
    "Git could not count the commits to push.",
  ).pipe(Effect.map((output) => Number(output.trim())));

/** The commits a push sends past the code host's branch, and the code host's commits the branch lacks. */
const againstRemote = (
  live: Live,
  remote: string,
): Effect.Effect<
  Pick<ShipSnapshot, "ahead" | "behind" | "remoteRevision">,
  NodeRuntimeError
> =>
  optionalRevision(live, `refs/remotes/${remote}/${live.branch}`).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          countCommits(live, ["HEAD", "--not", `--remotes=${remote}`]).pipe(
            Effect.map((ahead) => ({ ahead, behind: 0 })),
          ),
        onSome: (remoteRevision) =>
          Effect.all({
            ahead: countCommits(live, [`${remoteRevision}..HEAD`]),
            behind: countCommits(live, [`HEAD..${remoteRevision}`]),
            remoteRevision: Effect.succeed(remoteRevision),
          }),
      }),
    ),
  );

/** The repository's pull request template at HEAD, the first that exists and fits. */
const readTemplate = (live: Live) =>
  Effect.forEach(TEMPLATE_PATHS, (path) =>
    runGit(live.git, {
      args: ["cat-file", "blob", `HEAD:${path}`],
      maximumOutputBytes: MAX_TEMPLATE_BYTES,
      rootPath: live.rootPath,
    }).pipe(
      Effect.map((result) =>
        exitCode(result) === 0 ? Option.some(result.stdout) : Option.none(),
      ),
      Effect.orElseSucceed(() => Option.none<string>()),
    ),
  ).pipe(
    Effect.map((found): Pick<ShipSnapshot, "template"> =>
      Option.match(Option.firstSomeOf(found), {
        onNone: () => ({}),
        onSome: (template) => ({ template }),
      }),
    ),
  );

/**
 * The tree a commit of the worktree would hold, and the files it changes
 * against HEAD. The private index starts from HEAD, never from the
 * worktree's own: a copied file staged there would otherwise ship.
 */
const stagedSnapshot = Effect.fn("SessionShip.stagedSnapshot")(function* (
  access: ShipWorktreeAccess,
  live: Live,
  headRevision: string,
) {
  const indexFile = yield* access.index();
  const files = yield* diffFiles(live.git, {
    baseRevision: headRevision,
    excluded: yield* live.excluded,
    gitDirectory: live.gitDirectory,
    indexFile,
    indexSeeded: false,
    kind: "worktree",
    rootPath: live.rootPath,
  });
  const tree = yield* requireGit(
    live.git,
    { args: ["write-tree"], indexFile, rootPath: live.rootPath },
    "Git could not write the worktree snapshot.",
  ).pipe(
    Effect.flatMap((output) =>
      requireRevision(output, "Git returned an invalid tree."),
    ),
  );
  return { files, tree };
}, Effect.scoped);

/** HEAD, its tree and its first parent. */
const readHead = (live: Live) =>
  Effect.all({
    headRevision: gitRevision(
      live,
      ["rev-parse", "--verify", "HEAD"],
      "Git could not read the branch tip.",
    ),
    headTree: gitRevision(
      live,
      ["rev-parse", "--verify", "HEAD^{tree}"],
      "Git could not read the branch tree.",
    ),
    parent: optionalRevision(live, "HEAD^").pipe(
      Effect.map((parent): Pick<ShipSnapshot, "parentRevision"> =>
        Option.match(parent, {
          onNone: () => ({}),
          onSome: (parentRevision) => ({ parentRevision }),
        }),
      ),
    ),
  });

/** The remote the Node reads the code host from, and the github.com repository it names. */
const readCodeHost = (live: Live) =>
  remoteUrls(live.git, live.rootPath).pipe(
    Effect.map((urls) => {
      const host = detectCodeHost({
        remotes: parseRemoteUrls(urls),
        workspaceId: live.workspaceId,
      });
      return {
        remote: host.remote ?? "origin",
        ...(host.kind === "github" && host.repository !== undefined
          ? { repository: host.repository }
          : {}),
      } satisfies Pick<ShipSnapshot, "remote" | "repository">;
    }),
  );

/** HEAD, the tree a commit of the worktree would hold and the paths that differ from HEAD; it changes nothing. */
export const readWorktreeTree = Effect.fn("SessionShip.readTree")(function* (
  access: ShipWorktreeAccess,
  live: ShipWorktree,
) {
  const head = yield* gitRevision(
    live,
    ["rev-parse", "--verify", "HEAD"],
    "Git could not read the branch tip.",
  );
  const staged = yield* stagedSnapshot(access, live, head);
  return {
    head,
    tree: staged.tree,
    uncommitted: staged.files.map(({ path }) => path),
  };
});

/** Reads what a ship of the Session's worktree would publish; it changes nothing. */
export const readShipSnapshot = Effect.fn("SessionShip.read")(function* (
  access: ShipWorktreeAccess,
  sessionId: string,
) {
  const live = yield* access.live(sessionId);
  const head = yield* readHead(live);
  const staged = yield* stagedSnapshot(access, live, head.headRevision);
  const host = yield* readCodeHost(live);
  return {
    ...(yield* againstRemote(live, host.remote)),
    ...head.parent,
    ...host,
    ...(yield* readTemplate(live)),
    branch: live.branch,
    files: staged.files,
    headRevision: head.headRevision,
    headTree: head.headTree,
    sessionId,
    tree: staged.tree,
  } satisfies ShipSnapshot;
});

const branchMoved = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The Session's branch moved since the ship preview; preview it again.",
    true,
  );

/**
 * A ship's commit as Git writes it: the author, no hook and no signature.
 * `landed` runs once the branch holds the commit, before any follow-up
 * step that can still fail.
 */
type ShipCommit = {
  readonly author: { readonly email: string; readonly name: string };
  readonly headRevision: string;
  readonly landed: Effect.Effect<void>;
  readonly message: string;
  readonly sessionId: string;
  readonly tree: string;
};

const commitTree = (live: Live, commit: ShipCommit) =>
  gitRevision(
    live,
    [
      "-c",
      `user.name=${commit.author.name}`,
      "-c",
      `user.email=${commit.author.email}`,
      "-c",
      "commit.gpgsign=false",
      "commit-tree",
      commit.tree,
      "-p",
      commit.headRevision,
      "-m",
      commit.message,
    ],
    "Git could not commit the worktree snapshot.",
  );

/**
 * Commits the previewed tree on top of the previewed head and moves the
 * Session's branch with a compare-and-set, so a change since the preview
 * commits nothing. Once the branch moved, `landed` runs; the worktree's own
 * index then reads the new head; the files on disk stay as they are.
 */
export const commitShip = Effect.fn("SessionShip.commit")(function* (
  access: ShipWorktreeAccess,
  commit: ShipCommit,
) {
  const live = yield* access.live(commit.sessionId);
  const revision = yield* commitTree(live, commit);
  const moved = yield* runGit(live.git, {
    args: [
      "update-ref",
      `refs/heads/${live.branch}`,
      revision,
      commit.headRevision,
    ],
    rootPath: live.rootPath,
  });
  if (exitCode(moved) !== 0) return yield* Effect.fail(branchMoved());
  yield* commit.landed;
  yield* requireGit(
    live.git,
    { args: ["read-tree", "HEAD"], rootPath: live.rootPath },
    "Git could not refresh the worktree index after the commit.",
  );
  return revision;
});

/** `git push --porcelain` names a rejected ref with `[rejected]`; the code host's branch moved past ours. */
const REJECTED = /^!\t.*\[rejected\]/mu;

const pushRejected = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The code host's branch has commits this Session's branch lacks; bring them in, then preview the ship again.",
  );

const pushFailed = () =>
  makeNodeRuntimeError(
    "repository_unavailable",
    "The push failed: the code host refused it or the Node could not reach it. Run gh auth status as the user the Node runs as, then preview the ship again.",
    true,
  );

/** A ship's push; `landed` runs once the code host holds the branch, before the Node records its tracking branch. */
type ShipPush = {
  readonly landed: Effect.Effect<void>;
  readonly network: GitNetworkAccess;
  readonly remote: string;
  readonly repository: string;
  readonly revision: string;
  readonly sessionId: string;
};

/** The push itself: one commit to the branch's own name, never forced, no hook. */
const pushRevision = (live: Live, push: ShipPush) =>
  runGit(live.git, {
    args: [
      "push",
      "--porcelain",
      "--no-verify",
      `${push.network.origin}/${push.repository}.git`,
      `${push.revision}:refs/heads/${live.branch}`,
    ],
    network: push.network,
    rootPath: live.rootPath,
  }).pipe(
    Effect.mapError(pushFailed),
    Effect.flatMap((result) =>
      exitCode(result) === 0
        ? Effect.void
        : Effect.fail(
            REJECTED.test(result.stdout) ? pushRejected() : pushFailed(),
          ),
    ),
  );

/**
 * Pushes the Session's branch to github.com over HTTPS, then records the
 * code host's new tip as the remote-tracking branch. The credential is the
 * host's `gh` sign-in, which `gh` hands to Git through the one credential
 * helper the Node names; the Node never reads a token.
 */
export const pushShip = Effect.fn("SessionShip.push")(function* (
  access: ShipWorktreeAccess,
  push: ShipPush,
) {
  const live = yield* access.live(push.sessionId);
  yield* pushRevision(live, push);
  yield* push.landed;
  yield* requireGit(
    live.git,
    {
      args: [
        "update-ref",
        `refs/remotes/${push.remote}/${live.branch}`,
        push.revision,
      ],
      rootPath: live.rootPath,
    },
    "Git could not record the pushed branch.",
  );
});

export type SessionShipGit = {
  readonly commit: (
    commit: ShipCommit,
  ) => Effect.Effect<string, NodeRuntimeError>;
  readonly push: (push: ShipPush) => Effect.Effect<void, NodeRuntimeError>;
  readonly read: (
    sessionId: string,
  ) => Effect.Effect<ShipSnapshot, NodeRuntimeError>;
};

/** A ship's Git over the Session worktree service's resources. */
export const makeSessionShipGit = (
  access: ShipWorktreeAccess,
): SessionShipGit => ({
  commit: (commit) => commitShip(access, commit),
  push: (push) => pushShip(access, push),
  read: (sessionId) => readShipSnapshot(access, sessionId),
});
