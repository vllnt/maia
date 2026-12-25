import { isAbsolute } from "node:path";

import { Effect, type FileSystem, Option } from "effect";

import { readRepositoryInstructions } from "../../../repository-files/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { workerSkillInjected } from "../../../worker-skill/index.js";
import {
  denialSpellings,
  requireFoldersUnchanged,
  requireWorkerOutsideDenials,
  resolvedLocation,
  temporaryRootLocation,
} from "../../worker-folders/index.js";
import {
  CODEX_WORKER_GIT_CONFIG,
  CODEX_WORKER_SKILL_INSTRUCTIONS,
  codexInstructions,
  codexLaunchDirectory,
  codexProgramReads,
  codexSessionCacheDirectory,
  codexSessionGitConfigFile,
  codexSyncedSkillsInstructions,
  codexUntrustedFolders,
  type CodexWorkerProfile,
  type CodexWriteGrants,
} from "../session-launch/index.js";
import { acquireCodexSessionProcess } from "../transport/index.js";

import type { OpenInput } from "./open-thread.js";

/**
 * The injected worker Skill's instructions for a coding worker or an
 * orchestrator, under a line naming the Skill since Codex's own Skills list
 * stays off (D-234), its synced Skills, then its Project's, then the
 * repository's `AGENTS.md`, then its Agent's.
 */
export const workerInstructions = (
  input: OpenInput,
  repositoryInstructions: string | undefined,
): Pick<CodexWorkerProfile, "instructions"> =>
  codexInstructions([
    workerSkillInjected(input.preparation?.skills ?? [])
      ? CODEX_WORKER_SKILL_INSTRUCTIONS
      : undefined,
    codexSyncedSkillsInstructions(input.preparation?.syncedSkills ?? []),
    input.activation.projectInstructions,
    repositoryInstructions,
    input.activation.executor.instruction,
  ]);

/** The instruction file Codex reads itself in a folder it trusts. */
const CODEX_INSTRUCTION_FILES = ["AGENTS.md"] as const;

/**
 * The repository's `AGENTS.md` files, as Codex reads them: Codex trusts no
 * worker's folder, so it skips them and the Node reads them instead.
 */
export const repositoryInstructionsFor = (input: OpenInput) =>
  readRepositoryInstructions(input.dependencies.fileSystem, {
    names: CODEX_INSTRUCTION_FILES,
    root: input.activation.workingDirectory,
    start: codexLaunchDirectory(input.activation),
  }).pipe(Effect.map(Option.getOrUndefined));

/**
 * A coding worker's profile grants its Session's cache folder and, when the
 * preparation allowed it, reading its Project's Git metadata. It asks a
 * person its questions where the Node holds them; a reading worker never asks.
 */
export const workerProfile = (
  input: OpenInput,
  executable: string,
  denials: readonly string[],
): CodexWorkerProfile => {
  const platform = input.dependencies.platform ?? process.platform;
  const sandbox = { denials, reads: codexProgramReads(executable, platform) };
  return input.activation.access === "write"
    ? {
        access: "write",
        asks: input.dependencies.approvals !== undefined,
        grants: {
          cacheDirectory: codexSessionCacheDirectory(input.activation),
          gitConfigFile: codexSessionGitConfigFile(input.activation),
          ...(input.preparation?.gitRead === undefined
            ? {}
            : { gitRead: input.preparation.gitRead }),
          platform,
        },
        sandbox,
      }
    : { access: "read", sandbox };
};

const workerFilesFailed = () =>
  makeNodeRuntimeError(
    "storage_failed",
    "The coding Session's Git configuration or cache folder could not be prepared.",
  );

/** A folder the worker wrote stays until a later launch can remove it. */
const removeWorkerWritten = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
) =>
  fileSystem
    .remove(directory, { force: true, recursive: true })
    .pipe(
      Effect.catch(() =>
        Effect.logWarning(
          "maia.node.codex_session_cache_not_removed",
          new Map<string, unknown>([["directory", directory]]),
        ),
      ),
    );

/**
 * A coding worker's files: the Node writes the Git configuration into its
 * own Session folder, which the worker cannot write, and empties the cache
 * folder the worker may write, writing nothing inside it. The cache goes
 * when the runtime's scope ends, after its processes.
 */
const acquireWorkerFiles = (
  fileSystem: FileSystem.FileSystem,
  grants: CodexWriteGrants,
) =>
  Effect.acquireRelease(
    fileSystem
      .writeFileString(grants.gitConfigFile, CODEX_WORKER_GIT_CONFIG, {
        mode: 0o600,
      })
      .pipe(
        Effect.andThen(removeWorkerWritten(fileSystem, grants.cacheDirectory)),
        Effect.andThen(
          fileSystem.makeDirectory(grants.cacheDirectory, {
            mode: 0o700,
            recursive: true,
          }),
        ),
        Effect.mapError(workerFilesFailed),
      ),
    () => removeWorkerWritten(fileSystem, grants.cacheDirectory),
  );

/** A reading worker writes nowhere and runs no Git of its own here. */
export const acquireSessionFiles = (
  fileSystem: FileSystem.FileSystem,
  profile: CodexWorkerProfile,
) =>
  profile.access === "write"
    ? acquireWorkerFiles(fileSystem, profile.grants)
    : Effect.void;

/**
 * The read denials and the Node's private state, as named and where they
 * lie, so a link in either path (macOS's `/var`, a linked home folder or
 * auth file) cannot route a read around Codex's `deny` entry. The state
 * folder holds the database, accounts and secret stores, even when the
 * worktree holds it. The Session's own cache folder inside it stays
 * writable. Its Git configuration stays readable on macOS; Codex 0.172's
 * Linux sandbox lifts no read grant under a deny, so there Git finds no
 * global file and reads none, as the profile's masked home leaves it.
 * The profile also denies the shared temporary folder where it lies:
 * Codex names it `/tmp`, which on macOS is a link to `/private/tmp`.
 */
export const profileDenials = (input: OpenInput) =>
  denialSpellings([
    ...(input.dependencies.readDenials ?? []),
    input.activation.nodePrivateRoot,
  ]).pipe(
    Effect.flatMap((denials) =>
      temporaryRootLocation().pipe(
        Effect.map((temporary) => [...new Set([...denials, temporary])]),
      ),
    ),
  );

/**
 * The activation with the Node's state folder where it lies, so its denial
 * and every Session folder under it (cache, Git configuration, temporary
 * folder, home) name one real path. The Node refuses a relative one, and
 * one it cannot locate.
 */
export const withRealState = (
  input: OpenInput,
): Effect.Effect<OpenInput, NodeRuntimeError> =>
  isAbsolute(input.activation.nodePrivateRoot)
    ? resolvedLocation(input.activation.nodePrivateRoot).pipe(
        Effect.map((nodePrivateRoot) => ({
          ...input,
          activation: { ...input.activation, nodePrivateRoot },
        })),
      )
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The Node's state folder is not an absolute path.",
        ),
      );

/** A sandboxed worker's worktree and start folder, and what each lies outside. */
const workerFoldersOf = (input: OpenInput) => ({
  denials: input.dependencies.readDenials ?? [],
  folders: [
    input.activation.workingDirectory,
    codexLaunchDirectory(input.activation),
  ],
  stateRoot: input.activation.nodePrivateRoot,
});

/**
 * A sandboxed worker's activation with its worktree and start folder
 * where the Node checked them: each an existing folder outside every
 * folder private to the Node, spelled as the operating system stores it,
 * so Codex, its sandbox and the spawn all name the checked folder.
 */
export const withCheckedFolders = Effect.fn("CodexSession.checkedFolders")(
  function* (input: OpenInput) {
    if (input.activation.hostAuthority !== undefined) return input;
    const named = workerFoldersOf(input).folders;
    const checked = yield* requireWorkerOutsideDenials(workerFoldersOf(input));
    const [worktree, start] = checked;
    const { startDirectory, workingDirectory } = input.activation;
    return {
      ...input,
      activation: {
        ...input.activation,
        workingDirectory: worktree?.path ?? workingDirectory,
        ...(startDirectory === undefined || start === undefined
          ? {}
          : { startDirectory: { ...startDirectory, path: start.path } }),
      },
      workerFolders: { checked, named },
    };
  },
);

/**
 * Checks a worker's folders again right before a spawn, after the Node
 * made its per-Session folders: they still lie where they did, outside
 * every private folder.
 */
export const requireCheckedFolders = (input: OpenInput) =>
  input.workerFolders === undefined
    ? Effect.void
    : requireFoldersUnchanged(
        workerFoldersOf(input),
        input.workerFolders.checked,
      );

/** Spawns a worker's process once its folders still lie where the Node checked them. */
export const acquireCheckedProcess = (
  input: OpenInput,
  request: Parameters<typeof acquireCodexSessionProcess>[1],
) =>
  requireCheckedFolders(input).pipe(
    Effect.andThen(
      acquireCodexSessionProcess(input.dependencies.manager, request),
    ),
  );

/**
 * The folders a worker launch marks untrusted: its worktree and start
 * folder as named and where they lie as the operating system spells them
 * (the letter case and Unicode form Codex's own canonical path has), and
 * each folder above.
 */
export const untrustedFoldersFor = (input: OpenInput) =>
  codexUntrustedFolders([
    ...(input.workerFolders?.named ?? []),
    input.activation.workingDirectory,
    codexLaunchDirectory(input.activation),
  ]);
