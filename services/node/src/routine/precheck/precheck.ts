import { createHash } from "node:crypto";
import { join } from "node:path";

import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ManagedProcessExit } from "../../runtime/process/resource/contract/index.js";
import {
  type ContainedScriptRunner,
  readSetupScript,
  type SetupWorktree,
} from "../../session/index.js";
type FailedReason =
  | "precheck_failed"
  | "precheck_timeout"
  | "precheck_unconfirmed"
  | "workspace_unavailable";

/** What a precheck decided: the fire launches, or the settlement it records instead. */
export type PrecheckVerdict =
  | "run"
  | { readonly outcome: "failed"; readonly reason: FailedReason }
  | { readonly outcome: "skipped"; readonly reason: "precheck_skipped" };

/** A claimed time fire whose routine holds a precheck: the part of it the precheck reads. */
export type PrecheckedFire = {
  readonly fireId: string;
  readonly precheck: {
    readonly command: readonly string[];
    readonly digest: string;
    readonly timeoutSeconds: number;
  };
  readonly template: { readonly projectId: string };
};

export type RoutinePrecheckService = {
  /** The digest of the script files a precheck names, as the Project's Workspace holds them now. */
  readonly digest: (input: {
    readonly command: readonly string[];
    readonly projectId: string;
  }) => Effect.Effect<string, NodeRuntimeError>;
  /** Runs a fire's precheck in the contained script runner and answers whether the fire runs. */
  readonly run: (fire: PrecheckedFire) => Effect.Effect<PrecheckVerdict>;
};

export type RoutinePrecheckInput = {
  readonly fileSystem: FileSystem.FileSystem;
  /**
   * Whether this host can run the contained script runner; when it cannot,
   * the preview and the confirmation refuse a create with a precheck, so a
   * routine never waits to fail at each fire.
   */
  readonly ready: Effect.Effect<unknown, NodeRuntimeError>;
  /** The Node's one contained script runner, the one Project setup runs in. */
  readonly run: ContainedScriptRunner;
  /** A folder of the Node's own where each precheck gets an empty scratch folder. */
  readonly scratchRoot: string;
  readonly workspace: (
    projectId: string,
  ) => Effect.Effect<SetupWorktree, NodeRuntimeError>;
};

const refusedAsSetup = (error: NodeRuntimeError): NodeRuntimeError =>
  makeNodeRuntimeError(
    error.code,
    `The routine precheck is refused by the rules a setup script follows: ${error.message}`,
  );

const scriptDigest = (
  input: RoutinePrecheckInput,
  command: readonly string[],
  worktree: SetupWorktree,
) =>
  readSetupScript(input.fileSystem, {
    command,
    rootPath: worktree.rootPath,
  }).pipe(
    Effect.map((script) => `sha256:${script.digest}`),
    Effect.mapError(refusedAsSetup),
  );

/** Why a fire fails before or while its precheck runs. */
type Refusal = { readonly code: string; readonly reason: FailedReason };

const refusal =
  (reason: FailedReason) =>
  (error: NodeRuntimeError): Refusal => ({ code: error.code, reason });

const failed = (
  reason: FailedReason,
  code: string,
): Effect.Effect<PrecheckVerdict> =>
  Effect.logWarning(
    "maia.node.routine_precheck_failed",
    new Map<string, unknown>([
      ["code", code],
      ["reason", reason],
    ]),
  ).pipe(Effect.as({ outcome: "failed", reason } as const));

/** Exit 0 runs the fire; another exit code skips it; a signal or a lost process fails it. */
const verdictOfExit = (
  exit: ManagedProcessExit,
): Effect.Effect<PrecheckVerdict> => {
  if (exit.state !== "exited" || typeof exit.signal === "string")
    return failed("precheck_failed", exit.state);
  return Effect.succeed(
    exit.code === 0
      ? "run"
      : ({ outcome: "skipped", reason: "precheck_skipped" } as const),
  );
};

const scratchFolder = (input: RoutinePrecheckInput, fireId: string) => {
  const directory = join(input.scratchRoot, "routine-prechecks", fireId);
  return input.fileSystem
    .makeDirectory(directory, { mode: 0o700, recursive: true })
    .pipe(
      Effect.as(directory),
      Effect.mapError(() =>
        makeNodeRuntimeError(
          "path_invalid",
          "The precheck scratch folder cannot be created.",
        ),
      ),
    );
};

const commandIdOf = (fireId: string): string =>
  `command_precheck_${createHash("sha256").update(fireId).digest("hex").slice(0, 40)}`;

/** The Workspace a precheck runs in, while its script files still match the confirmed digest. */
const confirmedWorktree = (
  input: RoutinePrecheckInput,
  fire: PrecheckedFire,
): Effect.Effect<SetupWorktree, Refusal> =>
  input.workspace(fire.template.projectId).pipe(
    Effect.mapError(refusal("workspace_unavailable")),
    Effect.flatMap((worktree) =>
      scriptDigest(input, fire.precheck.command, worktree).pipe(
        Effect.mapError(refusal("precheck_unconfirmed")),
        Effect.flatMap((digest) =>
          digest === fire.precheck.digest
            ? Effect.succeed(worktree)
            : Effect.fail<Refusal>({
                code: "digest_changed",
                reason: "precheck_unconfirmed",
              }),
        ),
      ),
    ),
  );

/** Runs the script with no write access to the Workspace, without its Git directory, and stops it at its timeout. */
const launch = (
  input: RoutinePrecheckInput,
  fire: PrecheckedFire,
  worktree: SetupWorktree,
): Effect.Effect<ManagedProcessExit, Refusal> =>
  scratchFolder(input, fire.fireId).pipe(
    Effect.flatMap((temporaryDirectory) =>
      input.run({
        command: fire.precheck.command,
        commandId: commandIdOf(fire.fireId),
        gitCommonReadable: false,
        onSpawn: Effect.void,
        readOnlyWorktree: true,
        temporaryDirectory,
        wallTimeMilliseconds: fire.precheck.timeoutSeconds * 1000,
        worktree,
      }),
    ),
    Effect.mapError((error) =>
      refusal(
        error.code === "deadline_exceeded"
          ? "precheck_timeout"
          : "precheck_failed",
      )(error),
    ),
  );

/** A script whose files no longer match the confirmed digest does not run. */
const runPrecheck = (
  input: RoutinePrecheckInput,
  fire: PrecheckedFire,
): Effect.Effect<PrecheckVerdict> =>
  confirmedWorktree(input, fire).pipe(
    Effect.flatMap((worktree) => launch(input, fire, worktree)),
    Effect.matchEffect({
      onFailure: ({ code, reason }) => failed(reason, code),
      onSuccess: verdictOfExit,
    }),
    Effect.catchDefect(() => failed("precheck_failed", "defect")),
  );

/** A routine's precheck over the Node's one contained script runner. */
export const makeRoutinePrecheck = (
  input: RoutinePrecheckInput,
): RoutinePrecheckService => ({
  digest: ({ command, projectId }) =>
    input.ready.pipe(
      Effect.andThen(input.workspace(projectId)),
      Effect.flatMap((worktree) => scriptDigest(input, command, worktree)),
    ),
  run: (fire) => runPrecheck(input, fire),
});
