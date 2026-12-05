import {
  type BridgeHello,
  describeSshFailure,
  openNodeBridge,
  shellQuote,
  SSH_FAILURE_EXIT_CODE,
} from "@maiaos/sdk/node/effect";
import {
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  FileSystem,
  Random,
  Schedule,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  RemoteCommand,
  type RemoteCommandError,
  type RemoteRunOptions,
  type RemoteScriptResult,
  sshDestination,
} from "../command/index.js";
import {
  type ExecutableOverrides,
  type FileTree,
  type HostFacts,
  type InstallLock,
  parseProbeOutput,
  refusalReason,
  renderBridgeScript,
  renderLockScript,
  renderProbeScript,
  renderServiceStateScript,
  renderUnlockScript,
  type RootSpec,
  type ServiceDefinition,
  unitNameFor,
} from "../host/index.js";

import { RemoteInstallError } from "./error.js";
import {
  checkSessionsBack,
  describeLost,
  LIVE_STATE_LIST,
  readFailure,
  type SessionStates,
} from "./recovery.js";

const READY_DEADLINE = Duration.seconds(90);

const pair = (line: string): readonly [string, string] => {
  const separator = line.indexOf("=");
  return separator < 0
    ? ["", line]
    : [line.slice(0, separator), line.slice(separator + 1)];
};

/** The `key=value` lines a step prints, last value per key. */
export const keyValues = (stdout: string): ReadonlyMap<string, string> =>
  new Map(stdout.split("\n").map(pair));

/**
 * Every value a step printed for a repeated key, such as `removed`, that the
 * plan named; the filter ignores any other text from the host.
 */
export const listedValues = (
  stdout: string,
  key: string,
  allowed: ReadonlySet<string>,
): readonly string[] =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1))
    .filter((value) => allowed.has(value));

const commandFailure = (step: string) => (error: RemoteCommandError) =>
  new RemoteInstallError({
    code: "step_failed",
    message: `${step}: ${error.message}`,
  });

/** What the operator does about a host key that ssh refuses, which Maia never accepts on first use. */
const hostKeyRemedy = (target: string): string => {
  const destination = sshDestination(target);
  return destination === undefined
    ? ""
    : ` Verify its fingerprint, add it with "ssh ${destination}", then retry.`;
};

const UNEXPLAINED = "The remote command failed; its own output is not shown.";

/**
 * A step that exited non-zero. The report quotes nothing the remote printed:
 * ssh, a proxy, the login shell and every command the script ran share
 * standard error and can echo a path or a token. A refusing Maia script names
 * its reason by ID and Maia words it; exit 255 (ssh failing, or a command that
 * exits so) gets a fixed sentence for the failure it names; any other
 * failure says the command failed.
 */
const stepFailure = (
  step: string,
  target: string,
  result: RemoteScriptResult,
): RemoteInstallError => {
  const failed = `${step} failed on ${target} (exit ${String(result.exitCode)}).`;
  const reason = refusalReason(result.exitCode, result.stderr);
  if (reason !== undefined)
    return new RemoteInstallError({
      code: "step_failed",
      detail: reason,
      message: failed,
    });
  if (result.exitCode !== SSH_FAILURE_EXIT_CODE)
    return new RemoteInstallError({
      code: "step_failed",
      message: `${failed} ${UNEXPLAINED}`,
    });
  const cause = describeSshFailure(result.stderr);
  return new RemoteInstallError({
    code: "step_failed",
    message: `${failed} ${cause.message}${cause.kind === "host_key" ? hostKeyRemedy(target) : ""}`,
  });
};

/** Runs one remote step and fails with its diagnostics on a non-zero exit. */
export const runStep = (
  step: string,
  script: string,
  options?: RemoteRunOptions,
): Effect.Effect<RemoteScriptResult, RemoteInstallError, RemoteCommand> =>
  Effect.gen(function* () {
    const command = yield* RemoteCommand;
    const result = yield* command
      .run(script, options)
      .pipe(Effect.mapError(commandFailure(step)));
    return result.exitCode === 0
      ? result
      : yield* Effect.fail(stepFailure(step, command.target, result));
  });

/** The probe never creates or changes anything on the host. */
export const probeHost = (input: {
  readonly executables?: ExecutableOverrides;
  readonly profile: string;
  readonly root: RootSpec;
}): Effect.Effect<HostFacts, RemoteInstallError, RemoteCommand> =>
  runStep(
    "Probe",
    renderProbeScript({
      ...(input.executables === undefined
        ? {}
        : { executables: input.executables }),
      root: input.root,
      unit: unitNameFor(input.profile),
    }),
    { deadline: Duration.seconds(60) },
  ).pipe(
    Effect.flatMap((result) => {
      const parsed = parseProbeOutput(result.stdout);
      return parsed.ok
        ? Effect.succeed(parsed.facts)
        : Effect.fail(
            new RemoteInstallError({
              code: "probe_failed",
              message: parsed.message,
            }),
          );
    }),
  );

/** 32 hexadecimal digits that name the holder of the install lock. */
export const lockNonce = Effect.forEach(Array.from({ length: 32 }), () =>
  Random.nextIntBetween(0, 15),
).pipe(
  Effect.map((digits) => digits.map((digit) => digit.toString(16)).join("")),
);

/**
 * Runs `use` while holding the root's install lock under a fresh nonce,
 * which every locked step checks. Taking the lock fails when `install.json`
 * is no longer what the probe read. The nonce-checked unlock step runs after
 * every attempt, so it also frees a lock whose step outcome is unknown (a
 * dropped SSH connection, a deadline); it never touches another caller's
 * lock.
 */
export const withInstallLock = <TValue, TError, TContext>(
  lock: InstallLock & { readonly root: string },
  use: (nonce: string) => Effect.Effect<TValue, TError, TContext>,
): Effect.Effect<
  TValue,
  RemoteInstallError | TError,
  RemoteCommand | TContext
> =>
  lockNonce.pipe(
    Effect.flatMap((nonce) =>
      Effect.uninterruptible(
        runStep("Lock", renderLockScript({ ...lock, nonce })),
      ).pipe(
        Effect.andThen(use(nonce)),
        Effect.ensuring(
          runStep(
            "Unlock",
            renderUnlockScript({ nonce, root: lock.root }),
          ).pipe(Effect.ignore),
        ),
      ),
    ),
  );

/** Streams one local file into a remote upload script. */
export const uploadFile = (
  step: string,
  script: string,
  source: string,
): Effect.Effect<
  RemoteScriptResult,
  RemoteInstallError,
  FileSystem.FileSystem | RemoteCommand
> =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
    runStep(step, script, {
      compress: true,
      deadline: Duration.minutes(15),
      stdin: fileSystem.stream(source),
    }),
  );

const archiveCommand = (tree: FileTree) =>
  ChildProcess.make(
    "tar",
    [
      "--format",
      "ustar",
      "-cf",
      "-",
      "-C",
      tree.root,
      "--",
      ...tree.files.map((file) => file.path),
    ],
    {
      env: { ["COPYFILE_DISABLE"]: "1" },
      extendEnv: true,
      stderr: "ignore",
      stdin: "ignore",
      stdout: "pipe",
    },
  );

const archiveFailure = (message: string) =>
  new RemoteInstallError({ code: "artifacts_invalid", message });

/**
 * Streams a POSIX tar of the package's listed files (no extended
 * attributes) into a remote unpack script, and requires the local tar to
 * succeed too.
 */
export const uploadArchive = (
  step: string,
  script: string,
  tree: FileTree,
): Effect.Effect<
  RemoteScriptResult,
  RemoteInstallError,
  ChildProcessSpawner | RemoteCommand
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner;
      const archive = yield* spawner
        .spawn(archiveCommand(tree))
        .pipe(Effect.mapError((error) => archiveFailure(error.message)));
      const result = yield* runStep(step, script, {
        compress: true,
        deadline: Duration.minutes(15),
        stdin: archive.stdout,
      });
      const code = yield* archive.exitCode.pipe(
        Effect.mapError((error) => archiveFailure(error.message)),
      );
      return Number(code) === 0
        ? result
        : yield* Effect.fail(
            archiveFailure("tar could not archive the package."),
          );
    }),
  );

class NotReadyYet extends Data.TaggedError("NotReadyYet")<{
  readonly message: string;
}> {}

export type ServiceState = {
  readonly activeState: string;
  readonly linger: string;
  readonly mainPid: number;
  readonly restarts: number;
  readonly unitFileState: string;
};

/**
 * The service state and systemd's `LoadState`, which tells a unit it does
 * not know (`not-found`) from one whose file it cannot read; both print an
 * empty `UnitFileState`.
 */
export const readUnitState = (unitName: string) =>
  runStep("Service state", renderServiceStateScript(unitName)).pipe(
    Effect.map((result) => {
      const values = keyValues(result.stdout);
      const state: ServiceState = {
        activeState: values.get("ActiveState") ?? "unknown",
        linger: values.get("linger") ?? "unknown",
        mainPid: Number(values.get("MainPID") ?? "0") || 0,
        restarts: Number(values.get("NRestarts") ?? "0") || 0,
        unitFileState: values.get("UnitFileState") ?? "unknown",
      };
      return { loadState: values.get("LoadState") ?? "unknown", state };
    }),
  );

export const readServiceState = (unitName: string) =>
  readUnitState(unitName).pipe(Effect.map(({ state }) => state));

/** The command that starts a unit, which a failed start prints for a person to run. */
export const unitStartCommand = (unitName: string): string =>
  `systemctl --user start ${shellQuote(unitName)}`;

/** Asks systemd to start the unit; a failure carries systemd's words. */
export const startUnit = (unitName: string) =>
  runStep("Service start", unitStartCommand(unitName));

/**
 * Whether systemd runs the unit now; a stopped unit has no Sessions to
 * protect. A state systemd did not report fails the step: Maia never treats
 * an unknown unit as stopped.
 */
export const unitIsActive = (
  unitName: string,
): Effect.Effect<boolean, RemoteInstallError, RemoteCommand> =>
  readServiceState(unitName).pipe(
    Effect.flatMap((state) =>
      state.activeState === "unknown"
        ? Effect.fail(
            new RemoteInstallError({
              code: "step_failed",
              message: `systemd did not report whether ${unitName} runs; Maia changed nothing.`,
              remedy: `systemctl --user status ${unitName} shows the state.`,
            }),
          )
        : Effect.succeed(state.activeState === "active"),
    ),
  );

/**
 * A readiness failure that names the command showing why. The Node's journal
 * can carry credentials, so Maia never reads it; the operator runs it.
 */
const unitFailure = (unitName: string, problem: string) =>
  Effect.flatMap(RemoteCommand, (command) => {
    const journal = `journalctl --user -u ${unitName} -n 50`;
    const destination = sshDestination(command.target);
    return Effect.fail(
      new RemoteInstallError({
        code: "not_ready",
        detail: `Inspect it with: ${destination === undefined ? journal : `ssh ${destination} ${journal}`}`,
        message: `${unitName} ${problem}`,
      }),
    );
  });

const notReady = (error: { readonly message: string }) =>
  new NotReadyYet({ message: error.message });

/** Opens the bridge through the launcher and returns its ready frame. */
const greet = (launcherPath: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const command = yield* RemoteCommand;
      const handle = yield* command
        .spawn(renderBridgeScript(launcherPath))
        .pipe(Effect.mapError(notReady));
      const bridge = yield* openNodeBridge(handle).pipe(
        Effect.mapError(notReady),
      );
      return bridge.hello;
    }),
  );

export type ReadyReport = {
  readonly hello: BridgeHello;
  readonly service: ServiceState;
};

const attemptReady = (service: ServiceDefinition, version: string) =>
  Effect.gen(function* () {
    const state = yield* readServiceState(service.unitName);
    if (state.activeState === "failed") {
      return yield* unitFailure(service.unitName, "failed to start.");
    }
    if (state.activeState !== "active" || state.mainPid === 0) {
      return yield* Effect.fail(
        notReady({ message: `${service.unitName} is not active yet.` }),
      );
    }
    const hello = yield* greet(service.launcherPath);
    if (hello.version !== version) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "not_ready",
          message: `The bridge does not serve maia-node ${version}.`,
        }),
      );
    }
    return hello.status.pid === state.mainPid &&
      hello.status.lifecycle === "ready"
      ? { hello, service: state }
      : yield* Effect.fail(
          notReady({
            message: "The answering Node is not the unit's process.",
          }),
        );
  });

const requireHardContainment = (report: ReadyReport) => {
  const mode = report.hello.status.processResources.capability.mode;
  return mode === "hard_containment"
    ? Effect.succeed(report)
    : Effect.fail(
        new RemoteInstallError({
          code: "not_ready",
          message: `The Node runs but reports ${mode} process containment, not hard containment.`,
        }),
      );
};

/**
 * A Node that runs but would not start again after a reboot: the unit is not
 * enabled, or the user's services stop at logout (no linger). The host keeps
 * the new release, so this is not a reason to roll back.
 */
export const rebootProblem = (
  service: ServiceState,
  unitName: string,
): undefined | { readonly message: string; readonly remedy: string } => {
  if (service.unitFileState !== "enabled") {
    return {
      message: `The unit file state is ${service.unitFileState}, not enabled, so the Node does not start at boot.`,
      remedy: `Enable the unit persistently on the host with \`systemctl --user enable ${unitName}\`, then run the install again.`,
    };
  }
  return service.linger === "yes"
    ? undefined
    : {
        message:
          "Linger is off for this user, so its services stop at logout and do not start at boot.",
        remedy:
          'Enable linger once as an administrator with `sudo loginctl enable-linger "$USER"`, then run the install again.',
      };
};

const requireRebootSurvival = (unitName: string) => (report: ReadyReport) => {
  const problem = rebootProblem(report.service, unitName);
  return problem === undefined
    ? Effect.succeed(report)
    : Effect.fail(
        new RemoteInstallError({
          code: "reboot_unsafe",
          message: `The Node runs but would not survive a reboot. ${problem.message}`,
          remedy: problem.remedy,
        }),
      );
};

/**
 * Waits until systemd reports the unit active and the Node that answers
 * node.status through the SSH bridge is that unit's main process, ready and
 * under hard containment, with a bridge of the expected maia-node version.
 */
export const awaitNodeReady = (
  service: ServiceDefinition,
  version: string,
): Effect.Effect<ReadyReport, RemoteInstallError, RemoteCommand> =>
  attemptReady(service, version).pipe(
    Effect.retry({
      schedule: Schedule.spaced(Duration.seconds(1)),
      while: (error) => error._tag === "NotReadyYet",
    }),
    Effect.catchTag("NotReadyYet", (error) =>
      Effect.fail(
        new RemoteInstallError({ code: "not_ready", message: error.message }),
      ),
    ),
    Effect.timeoutOrElse({
      duration: READY_DEADLINE,
      orElse: () =>
        unitFailure(
          service.unitName,
          `did not become ready within ${Duration.format(READY_DEADLINE)}.`,
        ),
    }),
    Effect.flatMap(requireHardContainment),
    Effect.flatMap(requireRebootSurvival(service.unitName)),
  );

const SESSION_PAGE = 100;
const MAXIMUM_SESSION_PAGES = 50;
const SESSIONS_DEADLINE = Duration.seconds(120);

const sessionFailure = (message: string) =>
  new RemoteInstallError({ code: "not_ready", message });

const tooManySessions = new RemoteInstallError({
  code: "step_failed",
  message: "Too many live Sessions to check.",
});

type SessionLister = (
  parameters: {
    readonly afterCursor?: string;
    readonly limit: number;
    readonly states: typeof LIVE_STATE_LIST;
  },
  options: { readonly messageId: string },
) => Effect.Effect<
  {
    readonly items: readonly { readonly id: string; readonly state: string }[];
    readonly nextCursor?: string;
  },
  unknown
>;

type PageRead = {
  readonly cursor?: string;
  readonly page: number;
  readonly states: Map<string, string>;
};

/** Reads the pages one after another into `states`, up to the page bound. */
export const readPages = (
  list: SessionLister,
  read: PageRead,
): Effect.Effect<SessionStates, RemoteInstallError> =>
  read.page >= MAXIMUM_SESSION_PAGES
    ? Effect.fail(tooManySessions)
    : list(
        {
          limit: SESSION_PAGE,
          states: LIVE_STATE_LIST,
          ...(read.cursor === undefined ? {} : { afterCursor: read.cursor }),
        },
        { messageId: `update-sessions-${String(read.page)}` },
      ).pipe(
        Effect.mapError(readFailure),
        Effect.flatMap((result) => {
          result.items.forEach((item) => read.states.set(item.id, item.state));
          return result.nextCursor === undefined
            ? Effect.succeed(read.states)
            : readPages(list, {
                ...read,
                cursor: result.nextCursor,
                page: read.page + 1,
              });
        }),
      );

/**
 * Every live Session the Node lists, by ID, through the bridge the update
 * already trusts; Ended Sessions do not count, whatever their number.
 * A Node that does not answer, or lists more than the bound, fails; the
 * result is never a partial list.
 */
export const readSessionStates = (
  launcherPath: string,
): Effect.Effect<SessionStates, RemoteInstallError, RemoteCommand> =>
  Effect.scoped(
    Effect.gen(function* () {
      const command = yield* RemoteCommand;
      const handle = yield* command.spawn(renderBridgeScript(launcherPath));
      const bridge = yield* openNodeBridge(handle);
      return yield* readPages(
        (parameters, options) =>
          bridge.client.listSessions(parameters, options),
        { page: 0, states: new Map<string, string>() },
      );
    }),
  ).pipe(
    Effect.mapError((error: unknown) =>
      error instanceof RemoteInstallError ? error : readFailure(error),
    ),
  );

const sessionsPending = (
  before: readonly string[],
  after: SessionStates,
): Effect.Effect<void, NotReadyYet | RemoteInstallError> => {
  const check = checkSessionsBack(before, after);
  if (check._tag === "Lost") {
    return Effect.fail(sessionFailure(describeLost(check.problems)));
  }
  return check._tag === "Back"
    ? Effect.void
    : Effect.fail(
        new NotReadyYet({
          message: `${String(check.pending.length)} Sessions are still recovering.`,
        }),
      );
};

/**
 * A read that did not answer yet waits like a Session still recovering; any
 * other failure ends the wait. This runs on the read alone: a lost Session
 * is also `not_ready`, and `sessionsPending` fails it after this mapping, so
 * it never retries.
 */
const retryableRead = (error: RemoteInstallError) =>
  error.code === "not_ready"
    ? new NotReadyYet({ message: error.message })
    : error;

/** Keeps the latest reason the Sessions were not checked, for the deadline's message. */
const noteReason =
  (last: { reason: string }) => (error: NotReadyYet | RemoteInstallError) =>
    error._tag === "NotReadyYet"
      ? Effect.sync(() => {
          last.reason = error.message;
        })
      : Effect.void;

const withSessionsDeadline = <TContext>(
  check: Effect.Effect<void, RemoteInstallError, TContext>,
  last: { reason: string },
) =>
  check.pipe(
    Effect.timeoutOrElse({
      duration: SESSIONS_DEADLINE,
      orElse: () =>
        Effect.fail(
          sessionFailure(
            `Sessions did not recover within the deadline. Last check: ${last.reason}`,
          ),
        ),
    }),
  );

/**
 * Waits until every Session in `before` is alive again under its own ID. A
 * Session that is missing, failed or stopped fails the update at once; one
 * still recovering gets until the deadline, and so does a Node whose list
 * does not answer yet (a busy host, a restart under load). The deadline's
 * message keeps the last reason the check was not done.
 */
export const awaitSessionsBack = (
  launcherPath: string,
  before: readonly string[],
  read: typeof readSessionStates = readSessionStates,
): Effect.Effect<void, RemoteInstallError, RemoteCommand> =>
  before.length === 0
    ? Effect.void
    : Effect.suspend(() => {
        const last = { reason: "no read finished before the deadline" };
        return withSessionsDeadline(
          read(launcherPath).pipe(
            Effect.mapError(retryableRead),
            Effect.flatMap((after) => sessionsPending(before, after)),
            Effect.tapError(noteReason(last)),
            Effect.retry({
              schedule: Schedule.spaced(Duration.seconds(2)),
              while: (error) => error._tag === "NotReadyYet",
            }),
            Effect.catchTag("NotReadyYet", (error) =>
              Effect.fail(sessionFailure(error.message)),
            ),
          ),
          last,
        );
      });

/** Milliseconds `effect` took, with its value. */
export const timed = <TValue, TError, TContext>(
  effect: Effect.Effect<TValue, TError, TContext>,
): Effect.Effect<readonly [TValue, number], TError, TContext> =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const value = yield* effect;
    const finished = yield* Clock.currentTimeMillis;
    return [value, finished - started] as const;
  });

/**
 * How an update judges the Node it started: ready, and its Sessions back.
 * The defaults ask the real Node over its bridge; a test replaces them to
 * decide, from the files the update wrote, which release is healthy.
 */
export class NodeHealth extends Context.Reference<{
  readonly awaitReady: typeof awaitNodeReady;
  readonly awaitSessions: typeof awaitSessionsBack;
  readonly listSessions: typeof readSessionStates;
}>("@maiaos/node/remote/NodeHealth", {
  defaultValue: () => ({
    awaitReady: awaitNodeReady,
    awaitSessions: awaitSessionsBack,
    listSessions: readSessionStates,
  }),
}) {}
