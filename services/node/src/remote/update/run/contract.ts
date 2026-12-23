import { dirname, join } from "node:path";

import {
  Duration,
  Effect,
  Option,
  type PlatformError,
  Ref,
  Schema,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  type ChildProcessHandle,
  ChildProcessSpawner,
} from "effect/process/ChildProcessSpawner";

import { NODE_BUNDLE_FILES } from "../../../bundle/index.js";
import { LOCAL_HOST } from "../../command/index.js";
import { withoutTerminalControls } from "../../host/index.js";
import {
  REMOTE_INSTALL_ERROR_CODES,
  RemoteInstallError,
} from "../../install/index.js";
import {
  nodeProfile,
  nodeRootText,
  type UpdaterNode,
} from "../config/index.js";

import type { InstalledProcess, StagedInstall } from "./run.js";

/**
 * The version of the call from an updater to the installer of the release it
 * installs (ZU1a-2b). The updater runs the staged release's own
 * `maia-node remote install ... --contract 1`, so the release that lands
 * writes its own units. That installer prints `{"contract":1}` on stdout
 * before it reads the host, then one `--json` answer line, and writes its
 * step log to stderr. A release that does not know this version refuses the
 * flag before it reads the host. A release keeps answering every earlier
 * contract an installed updater can still send.
 */
export const INSTALL_CONTRACT = 1;

/** What an update asks of the drain inside the install it hands over. */
export type UpdateDrain = Pick<StagedInstall, "idleWait" | "restartBusy">;

/**
 * What the installer answers an updater beside the install's outcome: the
 * process that answered ready and, after a restart while busy, the count of
 * Sessions it cut.
 */
export const contractAnswer = (
  busySessions: number,
  instanceId: string,
): {
  readonly busySessions?: number;
  readonly contract: typeof INSTALL_CONTRACT;
  readonly instanceId: string;
} => ({
  ...(busySessions === 0 ? {} : { busySessions }),
  contract: INSTALL_CONTRACT,
  instanceId,
});

const MAX_ANSWER_CHARACTERS = 1024 * 1024;
const MAX_LOG_LINE = 4096;
/** The time the installer's logger puts before each step line; this run's logger adds its own. */
const LOG_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /u;

const decodeStart = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ contract: Schema.Literal(INSTALL_CONTRACT) }),
  ),
);

/**
 * One reason the installer gives for a host it refuses. The code is any text:
 * the installer is the release that lands, and may check what this one does
 * not know.
 */
const answeredBlocker = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  remedy: Schema.optionalKey(Schema.String),
});

/**
 * The detail of a failure the installer answers. A refused host adds its
 * blockers as text, each code with its message and remedy, so the updater's
 * report and its log name why the host cannot run the release.
 */
const detailOf = (
  detail: string | undefined,
  blockers: readonly (typeof answeredBlocker.Type)[],
): string | undefined => {
  if (blockers.length === 0) return detail;
  const named = blockers
    .map(({ code, message, remedy }) =>
      [`${code}: ${message}`, ...(remedy === undefined ? [] : [remedy])].join(
        " ",
      ),
    )
    .join("; ");
  return [
    ...(detail === undefined ? [] : [detail]),
    withoutTerminalControls(named).slice(0, MAX_LOG_LINE),
  ].join(" ");
};

const decodeAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        ok: Schema.Literal(true),
        result: Schema.Struct({
          busySessions: Schema.optionalKey(
            Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
          ),
          command: Schema.Literal("remote.install"),
          contract: Schema.Literal(INSTALL_CONTRACT),
          instanceId: Schema.String,
        }),
      }),
      Schema.Struct({
        blockers: Schema.optionalKey(Schema.Array(answeredBlocker)),
        detail: Schema.optionalKey(Schema.String),
        error: Schema.Struct({
          code: Schema.Literals(REMOTE_INSTALL_ERROR_CODES),
          message: Schema.String,
        }),
        ok: Schema.Literal(false),
        remedy: Schema.optionalKey(Schema.String),
      }),
    ]),
  ),
);

/**
 * The arguments of the installer call. Host, root, profile and keep are
 * always explicit, so a release whose defaults differ installs the same
 * target.
 */
export const contractArguments = (input: {
  readonly drain: UpdateDrain;
  readonly keep: number;
  readonly manifest: string;
  readonly node: UpdaterNode;
  readonly runtime: string;
}): readonly string[] => [
  "remote",
  "install",
  "host" in input.node ? input.node.host : LOCAL_HOST,
  "--release",
  input.manifest,
  "--node-runtime",
  input.runtime,
  "--root",
  nodeRootText(input.node),
  "--profile",
  nodeProfile(input.node),
  "--keep",
  String(input.keep),
  "--contract",
  String(INSTALL_CONTRACT),
  "--idle-wait",
  String(Math.round(Duration.toMillis(input.drain.idleWait) / 60_000)),
  ...(input.drain.restartBusy ? ["--restart-busy"] : []),
];

/** Passes each step line of the installer on to this run's log as it comes, and keeps the last one. */
const relayLog = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  last: Ref.Ref<string>,
) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => {
      const message = withoutTerminalControls(line.replace(LOG_TIME, ""));
      return Ref.set(last, message).pipe(
        Effect.andThen(Effect.logInfo(message.slice(0, MAX_LOG_LINE))),
      );
    }),
  );

const readAnswer = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFoldEffect(
      () => "",
      (text, chunk) =>
        text.length + chunk.length > MAX_ANSWER_CHARACTERS
          ? Effect.fail("it printed more than 1 MiB")
          : Effect.succeed(text + chunk),
    ),
  );

/**
 * The one answer line of an installer that took the call: what it installed,
 * which counts with exit code 0 alone, or its failure.
 */
const settle = (
  lines: readonly string[],
  exitCode: number,
  stopped: RemoteInstallError,
): Effect.Effect<InstalledProcess, RemoteInstallError> => {
  const [line, ...extra] = lines;
  const answer =
    extra.length === 0 ? Option.getOrUndefined(decodeAnswer(line)) : undefined;
  if (answer === undefined || (answer.ok && exitCode !== 0)) {
    return Effect.fail(stopped);
  }
  if (!answer.ok) {
    const { blockers = [], error, remedy } = answer;
    const detail = detailOf(answer.detail, blockers);
    return Effect.fail(
      new RemoteInstallError({
        ...error,
        ...(detail === undefined ? {} : { detail }),
        ...(remedy === undefined ? {} : { remedy }),
      }),
    );
  }
  const { busySessions, instanceId } = answer.result;
  return Effect.succeed(
    busySessions === undefined ? { instanceId } : { busySessions, instanceId },
  );
};

/** No contract line means the installer changed nothing; anything but one answer line after it means it may have stopped part way. */
const answerOf = (
  {
    exitCode,
    lastLog,
    stdout,
  }: Record<"lastLog" | "stdout", string> & {
    readonly exitCode: number;
  },
  version: string,
): Effect.Effect<InstalledProcess, RemoteInstallError> => {
  const [first, ...rest] = stdout.split("\n").filter((line) => line !== "");
  const detail = lastLog === "" ? {} : { detail: lastLog };
  return Option.isNone(decodeStart(first))
    ? Effect.fail(
        new RemoteInstallError({
          code: "artifacts_invalid",
          ...detail,
          message: `The installer of ${version} does not answer in install contract ${String(INSTALL_CONTRACT)}; nothing was changed and the running release stays.`,
        }),
      )
    : settle(
        rest,
        exitCode,
        new RemoteInstallError({
          code: "step_failed",
          ...detail,
          message: `The installer of ${version} ended (exit ${String(exitCode)}) without one answer in install contract ${String(INSTALL_CONTRACT)}; check the Node before the next update.`,
        }),
      );
};

type InstallerCall = {
  /** The arguments after the launcher, as `contractArguments` gives them. */
  readonly call: readonly string[];
  readonly manifest: string;
  readonly runtime: string;
  readonly version: string;
};

/**
 * Starts the staged release's launcher; one that cannot start has read
 * nothing. The compile cache stays off: each update stages to a new folder,
 * so every run would leave a cache entry behind.
 */
const startInstaller = ({ call, manifest, runtime, version }: InstallerCall) =>
  ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make(
        runtime,
        [join(dirname(manifest), NODE_BUNDLE_FILES.launcher), ...call],
        {
          env: { ["NODE_DISABLE_COMPILE_CACHE"]: "1" },
          extendEnv: true,
          stderr: "pipe",
          stdin: "ignore",
          stdout: "pipe",
        },
      ),
    ),
  ).pipe(
    Effect.mapError(
      (error) =>
        new RemoteInstallError({
          code: "artifacts_invalid",
          message: `Could not start the installer of ${version} with ${runtime}, which must also run on this machine: ${error.message}; nothing was changed and the running release stays.`,
        }),
    ),
  );

/** Reads the installer to its end: its answer, its exit code and its last step line. */
const readInstaller = (handle: ChildProcessHandle, version: string) =>
  Effect.gen(function* () {
    const last = yield* Ref.make("");
    const [stdout, , exitCode] = yield* Effect.all(
      [
        readAnswer(handle.stdout),
        relayLog(handle.stderr, last),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    const lastLog = (yield* Ref.get(last)).slice(0, MAX_LOG_LINE);
    return { exitCode: Number(exitCode), lastLog, stdout };
  }).pipe(
    Effect.mapError(
      (error) =>
        new RemoteInstallError({
          code: "step_failed",
          message: `The installer of ${version} could not be read to its end: ${typeof error === "string" ? error : error.message}.`,
        }),
    ),
  );

/**
 * Runs the installer of the staged release with `runtime`, on this process's
 * environment as the in-process install had it, and reads its answer. A
 * release that cannot start fails before it reads the host.
 */
export const runTargetInstaller = (
  input: InstallerCall,
): Effect.Effect<InstalledProcess, RemoteInstallError, ChildProcessSpawner> =>
  startInstaller(input).pipe(
    Effect.flatMap((handle) => readInstaller(handle, input.version)),
    Effect.flatMap((ended) => answerOf(ended, input.version)),
    Effect.scoped,
  );
