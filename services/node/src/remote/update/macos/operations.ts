import { openNodeBridge, shellQuote } from "@maiaos/sdk/node/effect";
import {
  Context,
  Data,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  Ref,
  Schedule,
  Schema,
} from "effect";

import { listAggregateEvents } from "../../../events/index.js";
import { MIGRATES_REFUSAL, readSelection } from "../../../release/index.js";
import { ProfilePaths } from "../../../runtime/index.js";
import {
  readServiceState,
  readTemporaryDirectory,
  requireService,
  restartService,
  type ServiceError,
  type ServiceManager,
  type ServiceNode,
  stopService,
} from "../../../service/index.js";
import { readDatabaseFile } from "../../../storage/database/index.js";
import { getAggregateRevision } from "../../../storage/journal/index.js";
import { RemoteCommand } from "../../command/index.js";
import {
  type CrashRollback,
  DEFAULT_DRAIN,
  type DrainOptions,
  drainToIdle,
  lockNonce,
  reconnecting,
  RemoteInstallError,
  type RemoteInstallErrorCode,
} from "../../install/index.js";

/**
 * A `local` updater Node on macOS: the Maia home whose launcher runs it, its
 * profile and the signed-in user whose launchd agent runs it.
 */
export type MacNode = ServiceNode;

/** What the updater gets on this machine's own world: every step goes through ports a test replaces. */
export type MacPlatform =
  FileSystem.FileSystem | RemoteCommand | ServiceManager;

/** A release step that may download and unpack a whole release. */
const RELEASE_DEADLINE = Duration.minutes(30);
/** How long a restarted Node gets to answer ready on its version, as on Linux. */
const READY_DEADLINE = Duration.minutes(2);
const READY_POLL = Duration.seconds(1);
const MESSAGE_LIMIT = 512;
/** The Node's newest journal events the crash watch reads: enough for 50 restarts. */
const JOURNAL_EVENTS = 100;
const NODE_SUBJECT = { aggregateId: "node", aggregateType: "node" } as const;

/** The Node that answered ready after a start: the run's `ProcessInfo`. */
type ProcessInfo = { readonly instanceId: string };

/** What an install gives back, as the run's `InstalledProcess`: after a restart while busy, the count of busy Sessions too. */
type InstalledProcess = ProcessInfo & { readonly busySessions?: number };

/** What one install on a Mac needs besides the Node: the parts of the run's `StagedInstall` it reads. */
export type MacRelease = {
  readonly idleWait: Duration.Duration;
  readonly restartBusy: boolean;
  readonly version: string;
};

/** What the updater reads of a Node's hello: the version that serves it and the Node's process. */
export type MacNodeHello = {
  readonly status: {
    readonly instanceId: string;
    readonly lifecycle: string;
    readonly pid: number;
  };
  readonly version: string;
};

/** How the updater reaches a macOS Node: its bridge for its hello and its drain, its journal for crashes. A test replaces it. */
export type MacNodeAccess = {
  readonly drain: (
    node: MacNode,
    temporary: string,
    options: Pick<DrainOptions, "busyRestart" | "idleWait">,
  ) => Effect.Effect<void, RemoteInstallError, RemoteCommand>;
  readonly hello: (
    node: MacNode,
    temporary: string,
  ) => Effect.Effect<MacNodeHello, RemoteInstallError, RemoteCommand>;
  /** When the Node came up after a run that ended without a clean stop, in epoch milliseconds. */
  readonly uncleanStarts: (
    profile: string,
  ) => Effect.Effect<readonly number[], RemoteInstallError>;
};

class NotReadyYet extends Data.TaggedError("NotReadyYet")<{
  readonly message: string;
}> {}

const failure = (code: RemoteInstallErrorCode, message: string) =>
  new RemoteInstallError({ code, message });

/** A refusal of the service code changed nothing; a failed manager step may have. */
const fromService = ({ message, reason }: ServiceError) =>
  failure(
    reason === "manager_failed" || reason === "file_failed"
      ? "step_failed"
      : "blocked",
    message,
  );

/** One command of the home's launcher, with the environment its Node runs with. */
const scriptOf = (
  node: MacNode,
  temporary: string,
  words: readonly string[],
): string =>
  `exec ${[
    "/usr/bin/env",
    `TMPDIR=${temporary}`,
    `MAIA_HOME=${node.layout.root}`,
    `${node.layout.binDirectory}/maia-node`,
    ...words,
  ]
    .map(shellQuote)
    .join(" ")}`;

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  ),
);

/** What a failed `--json` command said, cut short and without control characters. */
const messageOf = (stderr: string): string => {
  const line = stderr.trim().split("\n")[0] ?? "";
  const said = Option.match(decodeRefusal(line), {
    onNone: () => line,
    onSome: ({ error }) => error.message,
  });
  return said.slice(0, MESSAGE_LIMIT).replaceAll(/\p{C}/gu, "�");
};

/** Runs one `maia-node release` command of the home and fails with what it said. */
const releaseStep = (
  node: MacNode,
  temporary: string,
  words: readonly string[],
) =>
  Effect.gen(function* () {
    const command = yield* RemoteCommand;
    const named = `'maia-node release ${words.join(" ")}'`;
    const result = yield* command
      .run(scriptOf(node, temporary, ["release", ...words, "--json"]), {
        deadline: RELEASE_DEADLINE,
      })
      .pipe(
        Effect.mapError(({ message }) =>
          failure("step_failed", `${named} did not run: ${message}`),
        ),
      );
    if (result.exitCode !== 0) {
      return yield* Effect.fail(
        failure(
          "step_failed",
          `${named} failed (exit ${String(result.exitCode)}): ${messageOf(result.stderr)}`,
        ),
      );
    }
  });

/** The per-user temporary directory the service pins, where the Node publishes its connection. */
const temporaryOf = readTemporaryDirectory.pipe(
  Effect.flatMap(
    Option.match({
      onNone: () =>
        Effect.fail(
          failure(
            "blocked",
            "The system named no per-user temporary directory, so the Node's connection cannot be found.",
          ),
        ),
      onSome: Effect.succeed,
    }),
  ),
);

/** The version the home selects for the profile; none before its first selection. */
export const selectedOnMac = (
  node: MacNode,
): Effect.Effect<
  string | undefined,
  RemoteInstallError,
  FileSystem.FileSystem
> =>
  readSelection(node.layout).pipe(
    Effect.mapError(({ message }) => failure("probe_failed", message)),
    Effect.flatMap((selection) =>
      selection === undefined || selection.profile === node.profile
        ? Effect.succeed(selection?.current)
        : Effect.fail(
            failure(
              "not_installed",
              `${node.layout.root} serves profile ${selection.profile}, not ${node.profile}.`,
            ),
          ),
    ),
  );

/** The Node a step acts on, and the temporary directory its service pins. */
type MacStep = { readonly node: MacNode; readonly temporary: string };

/**
 * One look at the Node: fails `NotReadyYet` until launchd runs the profile's
 * service and the Node that answers through its bridge is that process,
 * ready, on `version`.
 */
const readyNow = ({ node, temporary }: MacStep, version: string) =>
  Effect.gen(function* () {
    const access = yield* Effect.service(MacNodeAccessReference);
    const state = yield* readServiceState(node).pipe(
      Effect.mapError(fromService),
    );
    const hello = yield* state.running && state.pid !== undefined
      ? access
          .hello(node, temporary)
          .pipe(Effect.mapError(({ message }) => new NotReadyYet({ message })))
      : Effect.fail(
          new NotReadyYet({ message: "The Node's service does not run yet." }),
        );
    const { instanceId, lifecycle, pid } = hello.status;
    if (hello.version === version && pid === state.pid && lifecycle === "ready")
      return { instanceId } satisfies ProcessInfo;
    return yield* Effect.fail(
      new NotReadyYet({
        message: `The Node that answers is not the service's ready ${version}.`,
      }),
    );
  });

/** Looks at the Node every second until it answers ready on `version`, for at most 2 minutes. */
const awaitReady = (step: MacStep, version: string) =>
  readyNow(step, version).pipe(
    Effect.retry({
      schedule: Schedule.spaced(READY_POLL),
      while: (error) => error._tag === "NotReadyYet",
    }),
    Effect.catchTag("NotReadyYet", ({ message }) =>
      Effect.fail(new RemoteInstallError({ code: "not_ready", message })),
    ),
    Effect.timeoutOrElse({
      duration: READY_DEADLINE,
      orElse: () =>
        Effect.fail(
          new RemoteInstallError({
            code: "not_ready",
            message: `The Node of profile ${step.node.profile} did not become ready on ${version} within ${Duration.format(READY_DEADLINE)}.`,
          }),
        ),
    }),
  );

/** Stops the Node, runs `release use previous`, starts it and waits for it on `previous`. */
const switchBack = (step: MacStep, previous: string) =>
  Effect.gen(function* () {
    const { node, temporary } = step;
    yield* stopService(node).pipe(Effect.mapError(fromService));
    yield* releaseStep(node, temporary, [
      "use",
      "previous",
      "--profile",
      node.profile,
      "--yes",
    ]).pipe(Effect.tapError(() => restartService(node).pipe(Effect.ignore)));
    yield* restartService(node).pipe(Effect.mapError(fromService));
    return yield* awaitReady(step, previous);
  });

const repairRemedy = (node: MacNode) =>
  `Check the Node with 'maia-node service show --profile ${node.profile}' and 'maia-node release status'; 'maia-node release use previous --profile ${node.profile}' then 'maia-node service start --profile ${node.profile}' takes it back by hand.`;

/** A Node the updater could not bring back: a repair holds updates until a person checks it. */
const unvouched = (node: MacNode, what: string, cause: RemoteInstallError) =>
  new RemoteInstallError({
    code: "step_failed",
    message: `${what}: ${cause.message}`,
    remedy: repairRemedy(node),
  });

/** After a release the home selected that never became ready: back to the version before, and the updater holds the release. */
const rollBackUnready = (
  step: MacStep,
  {
    previous,
    version,
  }: { readonly previous: string; readonly version: string },
  cause: RemoteInstallError,
) =>
  switchBack(step, previous).pipe(
    Effect.mapError((error) =>
      unvouched(
        step.node,
        `${version} did not become ready and the way back to ${previous} failed`,
        error,
      ),
    ),
    Effect.flatMap(() =>
      Effect.fail(
        new RemoteInstallError({
          code: "rolled_back",
          message: `${version} did not become ready (${cause.message}); the Node runs ${previous} again.`,
        }),
      ),
    ),
  );

/** Drains a Node launchd runs; a stopped Node has no Session to drain. */
const drainRunning = (
  { node, temporary }: MacStep,
  options: Pick<DrainOptions, "busyRestart" | "idleWait">,
) =>
  Effect.gen(function* () {
    const access = yield* Effect.service(MacNodeAccessReference);
    const { running } = yield* readServiceState(node).pipe(
      Effect.mapError(fromService),
    );
    if (running) yield* access.drain(node, temporary, options);
  });

/** What a selection moves between: the version the Node ran and the release. */
type MacSwitch = { readonly previous?: string; readonly version: string };

/**
 * `release use previous` when the selection moved away from `previous`
 * although `release update` failed; a failed way back starts the Node anyway
 * and opens a repair.
 */
const selectPrevious = (step: MacStep, { previous, version }: MacSwitch) =>
  Effect.gen(function* () {
    const { node, temporary } = step;
    const now = yield* Effect.option(selectedOnMac(node));
    if (previous === undefined || Option.getOrUndefined(now) === previous) {
      return;
    }
    yield* releaseStep(node, temporary, [
      "use",
      "previous",
      "--profile",
      node.profile,
      "--yes",
    ]).pipe(
      Effect.tapError(() => restartService(node).pipe(Effect.ignore)),
      Effect.mapError((error) =>
        unvouched(
          node,
          `${version} was not selected and the way back failed`,
          error,
        ),
      ),
    );
  });

/**
 * Brings the Node back after `release update` failed on the stopped profile:
 * the previous selection when it moved anyway, then a start. The release
 * counts as rolled back (`rolled_back`) when `release update` refused it
 * because it migrates the profile's data, which every later run meets again.
 * Any other failure, such as a busy install lock or an unfinished update,
 * fails the step (`step_failed`), and the run keeps its record of the attempt.
 */
const selectFailed = (
  step: MacStep,
  change: MacSwitch,
  cause: RemoteInstallError,
) =>
  Effect.gen(function* () {
    const { node } = step;
    const { previous, version } = change;
    yield* selectPrevious(step, change);
    yield* restartService(node).pipe(
      Effect.mapError(fromService),
      Effect.mapError((error) =>
        unvouched(
          node,
          `${version} was not selected and the Node did not start again`,
          error,
        ),
      ),
    );
    const migrates = cause.message.includes(MIGRATES_REFUSAL);
    return yield* Effect.fail(
      failure(
        migrates ? "rolled_back" : "step_failed",
        `${version} was not selected (${cause.message}); the Node runs ${previous ?? "its version before"} again.`,
      ),
    );
  });

/** Stops the Node, then selects `version` for its profile with `release update`. */
const selectStopped = (step: MacStep, change: MacSwitch) =>
  Effect.gen(function* () {
    const { node, temporary } = step;
    yield* stopService(node).pipe(Effect.mapError(fromService));
    yield* releaseStep(node, temporary, [
      "update",
      change.version,
      "--profile",
      node.profile,
      "--yes",
    ]).pipe(
      Effect.andThen(selectedOnMac(node)),
      Effect.filterOrFail(
        (selected) => selected === change.version,
        () =>
          failure(
            "step_failed",
            `The home does not select ${change.version} after the update.`,
          ),
      ),
      Effect.catchTag("RemoteInstallError", (error) =>
        selectFailed(step, change, error),
      ),
    );
  });

/** Starts the Node on the selected `version`; a Node that never gets ready goes back to `previous`. */
const startSelected = (
  step: MacStep,
  version: string,
  previous: string | undefined,
) =>
  restartService(step.node).pipe(
    Effect.mapError(fromService),
    Effect.andThen(awaitReady(step, version)),
    Effect.catchTag("RemoteInstallError", (error) =>
      previous === undefined
        ? Effect.fail(
            unvouched(step.node, `${version} did not become ready`, error),
          )
        : rollBackUnready(step, { previous, version }, error),
    ),
  );

/**
 * Asks `release use <version> --dry-run` while the Node still runs whether
 * the installed release would migrate the profile's data: the preview
 * plans, with no lock and no record. `release update --yes` refuses such a
 * release, so the install stops here, before the drain and the stop, and the
 * updater holds the release with a plain reason. Any other answer goes on:
 * the update on the stopped profile checks again and stays the authority.
 */
const refuseMigrating = (step: MacStep, { previous, version }: MacSwitch) =>
  releaseStep(step.node, step.temporary, [
    "use",
    version,
    "--profile",
    step.node.profile,
    "--dry-run",
  ]).pipe(
    Effect.catchTag("RemoteInstallError", (error) =>
      error.message.includes(MIGRATES_REFUSAL)
        ? Effect.fail(
            new RemoteInstallError({
              code: "blocked",
              held: true,
              message: `${version} would migrate the data of profile ${step.node.profile}, and the macOS updater does not install a release that migrates data yet. The Node was not stopped and keeps running ${previous ?? "its version"}. Nothing needs doing: the updater holds ${version}, and holds each later release that brings the same migration, until updates can migrate a profile's data.`,
            }),
          )
        : Effect.void,
    ),
  );

/**
 * Updates a macOS Node to the release: `release install` while the Node runs,
 * a `release use --dry-run` that holds a release migrating the profile's
 * data before anything changes, the drain the update asks for, a launchd
 * stop, `release update <version> --yes` on the stopped profile, then a start
 * (`kickstart -k` when launchd still holds the service) and the wait for the
 * Node to answer ready on the version. A release that never becomes ready
 * goes back with `release use previous`, as on Linux.
 */
export const installOnMac = (
  node: MacNode,
  release: MacRelease,
): Effect.Effect<InstalledProcess, RemoteInstallError, MacPlatform> =>
  Effect.gen(function* () {
    const { idleWait, restartBusy, version } = release;
    yield* requireService(node).pipe(Effect.mapError(fromService));
    const previous = yield* selectedOnMac(node);
    const step: MacStep = { node, temporary: yield* temporaryOf };
    yield* releaseStep(node, step.temporary, ["install", version]).pipe(
      Effect.mapError(({ message }) => failure("artifacts_invalid", message)),
    );
    const change = { ...(previous === undefined ? {} : { previous }), version };
    yield* refuseMigrating(step, change);
    const cut = yield* Ref.make(0);
    yield* drainRunning(step, {
      idleWait,
      ...(restartBusy ? { busyRestart: { cut } } : {}),
    });
    yield* selectStopped(step, change);
    const ready = yield* startSelected(step, version, previous);
    return {
      ...ready,
      ...(restartBusy ? { busySessions: yield* Ref.get(cut) } : {}),
    };
  });

/** Waits for the macOS Node to answer ready on `version`. */
export const readyOnMac = (
  node: MacNode,
  version: string,
): Effect.Effect<ProcessInfo, RemoteInstallError, MacPlatform> =>
  temporaryOf.pipe(
    Effect.flatMap((temporary) => awaitReady({ node, temporary }, version)),
  );

/**
 * Takes the Node back to the version selected before its update, between a
 * launchd stop and a start. `release update` refuses a release that migrates
 * the profile's data, so the version before opens that data unchanged and
 * the rollback restores no database.
 */
export const rollBackOnMac = (
  node: MacNode,
): Effect.Effect<CrashRollback, RemoteInstallError, MacPlatform> =>
  Effect.gen(function* () {
    const selection = yield* readSelection(node.layout).pipe(
      Effect.mapError(({ message }) => failure("not_installed", message)),
    );
    if (selection?.previous === undefined) {
      return yield* Effect.fail(
        failure(
          "not_installed",
          `${node.layout.root} names no version before ${selection?.current ?? "the current one"} to go back to.`,
        ),
      );
    }
    const { current, previous } = selection;
    yield* requireService(node).pipe(Effect.mapError(fromService));
    yield* switchBack({ node, temporary: yield* temporaryOf }, previous);
    return { from: current, to: previous };
  });

/** When the home last switched its version, in epoch milliseconds: the time of its selection file. */
const switchedAt = (node: MacNode) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.stat(node.layout.pointer),
  ).pipe(
    Effect.map(({ mtime }) =>
      Option.match(mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      }),
    ),
    Effect.mapError(() =>
      failure("not_installed", `${node.layout.root} selects no version.`),
    ),
  );

/**
 * The crashes of the Node since its home last switched version, as epoch
 * seconds: each start after a run that ended without a clean stop, as the
 * profile's journal records it. launchd starts a Node that exits with a
 * failure again (`KeepAlive`), and that start records the crash, as the
 * Linux unit's ledger records a failed exit.
 */
export const crashesOnMac = (
  node: MacNode,
): Effect.Effect<readonly number[], RemoteInstallError, MacPlatform> =>
  Effect.gen(function* () {
    const access = yield* Effect.service(MacNodeAccessReference);
    const since = yield* switchedAt(node);
    const starts = yield* access.uncleanStarts(node.profile);
    return starts
      .filter((time) => time >= since)
      .map((time) => Math.floor(time / 1000));
  });

/** The bridge of the profile's Node, opened through the home's launcher for each call. */
const openBridge =
  (command: RemoteCommand["Service"], node: MacNode, temporary: string) =>
  <TValue>(
    use: (
      bridge: Effect.Success<ReturnType<typeof openNodeBridge>>,
    ) => Effect.Effect<TValue, unknown>,
  ) =>
    Effect.scoped(
      command
        .spawn(scriptOf(node, temporary, ["bridge", "--profile", node.profile]))
        .pipe(Effect.flatMap(openNodeBridge), Effect.flatMap(use)),
    );

const bridgeFailure = (error: unknown) =>
  failure(
    "step_failed",
    `The Node's bridge did not answer: ${error instanceof Error ? error.message : "unknown failure"}`,
  );

const decodeStarted = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ previousShutdown: Schema.String })),
);

/** When the Node came up after an unclean end, in epoch milliseconds, from the newest events of the journal at `path`. */
export const uncleanStartsIn = (path: string) =>
  readDatabaseFile(path, (database) => {
    const revision = getAggregateRevision(database, NODE_SUBJECT);
    if (revision === undefined) return [];
    const after = BigInt(revision) - BigInt(JOURNAL_EVENTS);
    return listAggregateEvents(database, {
      ...NODE_SUBJECT,
      afterAggregateSequence: String(after > 0n ? after : 0n),
      limit: JOURNAL_EVENTS,
    });
  }).pipe(
    Effect.map((events) =>
      events.flatMap(({ eventType, payloadJson, recordedAt }) =>
        eventType === "node.started" &&
        Option.getOrUndefined(decodeStarted(payloadJson))?.previousShutdown ===
          "unclean"
          ? Option.toArray(
              Option.map(DateTime.make(recordedAt), DateTime.toEpochMillis),
            )
          : [],
      ),
    ),
  );

const liveUncleanStarts = (profile: string) =>
  Effect.gen(function* () {
    const paths = yield* ProfilePaths;
    const database = yield* paths.locateDatabase({ profile });
    return yield* uncleanStartsIn(database);
  }).pipe(
    Effect.provide(ProfilePaths.layer),
    Effect.mapError(() =>
      failure(
        "step_failed",
        `The journal of profile ${profile} could not be read for crashes.`,
      ),
    ),
  );

const liveAccess: MacNodeAccess = {
  drain: (node, temporary, options) =>
    Effect.gen(function* () {
      const open = openBridge(yield* RemoteCommand, node, temporary);
      yield* drainToIdle(
        reconnecting((use) => open((bridge) => use(bridge.client))),
        yield* lockNonce,
        { ...DEFAULT_DRAIN, ...options },
      );
    }),
  hello: (node, temporary) =>
    Effect.flatMap(RemoteCommand, (command) =>
      openBridge(
        command,
        node,
        temporary,
      )((bridge) => Effect.succeed(bridge.hello)),
    ).pipe(Effect.mapError(bridgeFailure)),
  uncleanStarts: liveUncleanStarts,
};

/** How the updater reaches a macOS Node; the live bridge and journal unless a test replaces them. */
export class MacNodeAccessReference extends Context.Reference<MacNodeAccess>(
  "@maiaos/node/remote/update/MacNodeAccess",
  { defaultValue: () => liveAccess },
) {}
