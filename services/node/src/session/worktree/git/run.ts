import { Effect } from "effect";

import {
  type GitNetworkAccess,
  repositoryInspectorInternals,
} from "../../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type {
  ProcessResourceManagerService,
  ProcessResourceOwner,
} from "../../../runtime/process/resource/contract/index.js";

/** Git for one coding Session, under the Node's hardened Git runner. */
export type SessionGit = {
  /** Pins a worktree's Git directory; Git then never reads its `.git` file. */
  readonly gitDirectory?: string;
  readonly manager: ProcessResourceManagerService;
  readonly owner: ProcessResourceOwner & { readonly kind: "git-inspection" };
};

export type GitInput = {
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
    owner: context.owner,
    ...repositoryInspectorInternals.managedGitTarget(),
  });

type GitResult = Effect.Success<ReturnType<typeof runGit>>;

export const exitCode = (result: GitResult): number | undefined =>
  result.exit.state === "exited" && typeof result.exit.signal !== "string"
    ? (result.exit.code ?? undefined)
    : undefined;

export const gitFailed = (message: string): NodeRuntimeError =>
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
