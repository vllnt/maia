import { Effect, Option } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { detectCodeHost, parseRemoteUrls } from "../checkout/index.js";
import {
  diffFiles,
  exitCode,
  remoteUrls,
  requireGit,
  requireRevision,
  runGit,
} from "../git/index.js";

import {
  countCommits,
  gitRevision,
  type Live,
  MAX_TEMPLATE_BYTES,
  optionalRevision,
  type ShipSnapshot,
  type ShipWorktreeAccess,
  TEMPLATE_PATHS,
} from "./access.js";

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
