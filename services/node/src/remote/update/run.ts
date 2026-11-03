import { Clock, Effect, type FileSystem, type Scope } from "effect";

import { channelOfVersion, compareVersions } from "../../release/index.js";
import { RemoteInstallError } from "../install/index.js";

import {
  DEFAULT_SOAK_MINUTES,
  type UpdaterConfig,
  type UpdaterNode,
} from "./config.js";
import {
  type NodeState,
  readState,
  type UpdaterState,
  withAttempt,
  withNode,
  withoutAttempt,
  writeState,
} from "./state.js";

const MINUTE_MS = 60_000;

/** What one updater run did to a Node. `busy` covers a drain that timed out and a pause set mid-run. */
export type NodeOutcome =
  "busy" | "current" | "failed" | "held" | "updated" | "waiting";

export type NodeReport = {
  readonly detail?: string;
  readonly name: string;
  readonly outcome: NodeOutcome;
};

export type UpdateReport = {
  readonly nodes: readonly NodeReport[];
  /** True when a pause on this machine stopped the run at its start. */
  readonly paused: boolean;
  readonly target?: string;
};

/** The instance a Node answered as; a new one, or none, means it restarted. */
export type ProcessInfo = { readonly instanceId: string };

/** The places the run touches the world; tests supply their own. */
export type UpdateOperations<TContext = never> = {
  /** Fails with code `paused` while a pause holds updates on this machine. */
  readonly assertNotPaused: Effect.Effect<void, RemoteInstallError, TContext>;
  /**
   * Installs the staged release, which must be `version`, on one Node,
   * draining and rolling back as install does. Gives the process that
   * answered ready.
   */
  readonly install: (
    node: UpdaterNode,
    manifest: string,
    version: string,
  ) => Effect.Effect<ProcessInfo, RemoteInstallError, TContext>;
  /** The version a Node runs now; undefined when Maia installed nothing there. */
  readonly installedVersion: (
    node: UpdaterNode,
  ) => Effect.Effect<string | undefined, RemoteInstallError, TContext>;
  /** Waits for a Node to be ready on `version` and gives the process that answered. */
  readonly ready: (
    node: UpdaterNode,
    version: string,
  ) => Effect.Effect<ProcessInfo, RemoteInstallError, TContext>;
  /** The exact version the channel names now. */
  readonly resolve: (
    channel: string,
  ) => Effect.Effect<string, RemoteInstallError, TContext>;
  /** Downloads and verifies a version; the scope owns the staging directory. */
  readonly stage: (
    version: string,
  ) => Effect.Effect<string, RemoteInstallError, Scope.Scope | TContext>;
};

type Step = {
  readonly report: NodeReport;
  readonly state: UpdaterState;
  readonly stop: boolean;
};

/** One Node with the Node before it and the state as the run saw it. */
type Position = {
  readonly node: UpdaterNode;
  readonly previous?: UpdaterNode;
  readonly state: UpdaterState;
};

type Environment<TContext> = {
  readonly nodes: readonly UpdaterNode[];
  readonly operations: UpdateOperations<TContext>;
  readonly soakMs: number;
  readonly staged: Effect.Effect<
    string,
    RemoteInstallError,
    Scope.Scope | TContext
  >;
  readonly stateFile: string;
  readonly target: string;
};

const stopped = (
  { node, state }: Position,
  outcome: NodeOutcome,
  detail?: string,
): Step => ({
  report: {
    name: node.name,
    outcome,
    ...(detail === undefined ? {} : { detail }),
  },
  state,
  stop: true,
});

const describeError = ({ code, message }: RemoteInstallError): string =>
  `${code}: ${message}`;

/** One install under way: the position, the state with its attempt record, and the target. */
type Attempt = {
  readonly attempted: UpdaterState;
  readonly position: Position;
  readonly target: string;
};

/** Install failures that come before the Node changes; any other may have swapped or rolled back. */
const BEFORE_CHANGES: ReadonlySet<string> = new Set([
  "artifacts_invalid",
  "blocked",
  "busy",
  "not_installed",
  "paused",
  "plan_changed",
  "probe_failed",
]);

/**
 * The step after a failed install. A rollback that finished holds the target;
 * a failure before the Node changed drops the attempt; any other failure
 * keeps the attempt record, so the next run reconciles it and never installs
 * the same target on a Node whose state it cannot vouch for.
 */
const afterInstallError = (
  attempt: Attempt,
  error: RemoteInstallError,
): Step => {
  const { attempted, position, target } = attempt;
  const { node, state } = position;
  if (error.code === "busy" || error.code === "paused") {
    return stopped(position, "busy", error.code);
  }
  const next = (() => {
    if (error.code === "rolled_back") {
      return withNode(withoutAttempt(state, node.name), node.name, {
        failed: target,
      });
    }
    return BEFORE_CHANGES.has(error.code) ? state : attempted;
  })();
  return stopped({ ...position, state: next }, "failed", describeError(error));
};

/** The Node's record once an install reached ready. */
const afterInstall = (
  { node, state }: Position,
  record: { readonly instanceId: string; readonly target: string },
) =>
  Effect.map(Clock.currentTimeMillis, (reachedAt): Step => ({
    report: { name: node.name, outcome: "updated" },
    state: withoutAttempt(
      withNode(state, node.name, {
        instanceId: record.instanceId,
        reachedAt,
        version: record.target,
      }),
      node.name,
    ),
    stop: false,
  }));

const installStaged = <TContext>(
  position: Position,
  environment: Environment<TContext>,
) =>
  Effect.gen(function* () {
    const { node, state } = position;
    const { operations, staged, stateFile, target } = environment;
    const manifest = yield* staged;
    const attempted = withAttempt(state, node.name, target);
    yield* writeState(stateFile, attempted);
    return yield* operations.install(node, manifest, target).pipe(
      Effect.flatMap(({ instanceId }) =>
        afterInstall(position, { instanceId, target }),
      ),
      Effect.catchTag("RemoteInstallError", (error) =>
        Effect.succeed(
          afterInstallError({ attempted, position, target }, error),
        ),
      ),
    );
  }).pipe(
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.succeed(stopped(position, "failed", describeError(error))),
    ),
  );

const probe = <TContext>(
  node: UpdaterNode,
  operations: UpdateOperations<TContext>,
) =>
  operations.installedVersion(node).pipe(
    Effect.map((version) => ({ version })),
    Effect.catchTag("RemoteInstallError", (error) => Effect.succeed({ error })),
  );

type Timing = {
  readonly now: number;
  readonly soakMs: number;
  readonly target: string;
};

/** True once the Node before has run the target for the whole soak time. */
const soakOpen = (
  { previous, state }: Position,
  { now, soakMs, target }: Timing,
): boolean => {
  const before =
    previous === undefined ? undefined : state.nodes[previous.name];
  return (
    before?.version === target &&
    before.reachedAt !== undefined &&
    now - before.reachedAt >= soakMs
  );
};

const current = ({ node, state }: Position, { now, target }: Timing): Step => ({
  report: { name: node.name, outcome: "current" },
  state:
    state.nodes[node.name]?.version === target
      ? state
      : withNode(state, node.name, { reachedAt: now, version: target }),
  stop: false,
});

/**
 * True when the update does not move forward on one channel: the versions are not
 * installable versions of one channel, or the target is the older build. A
 * signature proves who published a release, not which release is newest, so
 * anything unclear fails closed; go back with `remote rollback` or install a
 * release by hand.
 */
export const movesBackOrUnclear = (
  target: string,
  installed: string,
): boolean => {
  try {
    return (
      channelOfVersion(target) !== channelOfVersion(installed) ||
      compareVersions(target, installed) < 0
    );
  } catch {
    return true;
  }
};

/** The step a Node that needs no install gets, or undefined when it needs one. */
const settle = (
  position: Position,
  installed: string | undefined,
  timing: Timing,
): Step | undefined => {
  const { previous } = position;
  if (installed === undefined) {
    return stopped(position, "failed", "Maia installed no release here");
  }
  if (installed === timing.target) return current(position, timing);
  if (movesBackOrUnclear(timing.target, installed)) {
    return stopped(
      position,
      "failed",
      `${timing.target} does not follow the installed ${installed} on one channel; use remote rollback or install by hand`,
    );
  }
  return previous === undefined || soakOpen(position, timing)
    ? undefined
    : stopped(
        position,
        "waiting",
        `${previous.name} has not run ${timing.target} long enough`,
      );
};

/**
 * Settles an install a dead run left unfinished. A Node on the attempted
 * version starts its soak over; any other Node holds that version, because
 * the run may have rolled it back.
 */
const reconcile = (
  position: Position,
  installed: string | undefined,
  now: number,
): Position => {
  const { node, state } = position;
  const attempt = state.attempts?.[node.name];
  if (attempt === undefined) return position;
  const cleared = withoutAttempt(state, node.name);
  return {
    ...position,
    state:
      installed === attempt
        ? withNode(cleared, node.name, { reachedAt: now, version: attempt })
        : withNode(cleared, node.name, { failed: attempt }),
  };
};

/** The position with the earlier Node's soak record replaced. */
const soakRestart = (
  position: Position,
  previous: UpdaterNode,
  record: NodeState,
): Position => ({
  ...position,
  state: withNode(position.state, previous.name, record),
});

const checkPrevious = <TContext>(
  previous: UpdaterNode,
  environment: Environment<TContext>,
) =>
  environment.operations.ready(previous, environment.target).pipe(
    Effect.map((info) => ({ info })),
    Effect.catchTag("RemoteInstallError", (error) => Effect.succeed({ error })),
  );

/**
 * The step that stops a rollout when the Node before is not provably healthy
 * on the target, or undefined when the rollout may advance. A Node that is
 * not ready, or that restarted since its soak began, starts the soak over.
 */
const gate = <TContext>(
  position: Position,
  environment: Environment<TContext>,
) =>
  Effect.gen(function* () {
    const { previous, state } = position;
    if (previous === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const checked = yield* checkPrevious(previous, environment);
    if ("error" in checked) {
      return stopped(
        soakRestart(position, previous, { reachedAt: now }),
        "failed",
        `${previous.name} is not ready: ${describeError(checked.error)}`,
      );
    }
    if (state.nodes[previous.name]?.instanceId === checked.info.instanceId)
      return;
    const { instanceId } = checked.info;
    return stopped(
      soakRestart(position, previous, { instanceId, reachedAt: now }),
      "waiting",
      `${previous.name} restarted; its soak starts over`,
    );
  });

const stepNode = <TContext>(
  position: Position,
  environment: Environment<TContext>,
) =>
  Effect.gen(function* () {
    const { node } = position;
    const { operations, soakMs, target } = environment;
    const probed = yield* probe(node, operations);
    if ("error" in probed) {
      return stopped(position, "failed", describeError(probed.error));
    }
    const now = yield* Clock.currentTimeMillis;
    const settled = reconcile(position, probed.version, now);
    if (settled.state.nodes[node.name]?.failed === target) {
      return stopped(
        settled,
        "held",
        "rolled back earlier; waits for a newer release",
      );
    }
    const quiet = settle(settled, probed.version, { now, soakMs, target });
    if (quiet !== undefined) return quiet;
    return (
      (yield* gate(settled, environment)) ??
      (yield* installStaged(settled, environment))
    );
  });

const walk = <TContext>(
  index: number,
  progress: {
    readonly reports: readonly NodeReport[];
    readonly state: UpdaterState;
  },
  environment: Environment<TContext>,
): Effect.Effect<
  readonly NodeReport[],
  RemoteInstallError,
  FileSystem.FileSystem | Scope.Scope | TContext
> =>
  Effect.gen(function* () {
    const { nodes, stateFile } = environment;
    const node = nodes[index];
    if (node === undefined) return progress.reports;
    const step = yield* stepNode(
      { node, previous: nodes[index - 1], state: progress.state },
      environment,
    );
    yield* writeState(stateFile, step.state);
    const reports = [...progress.reports, step.report];
    return step.stop
      ? reports
      : yield* walk(index + 1, { reports, state: step.state }, environment);
  });

const isOnChannel = (version: string, channel: string): boolean => {
  try {
    return channelOfVersion(version) === channel;
  } catch {
    return false;
  }
};

/** The registry's answer for a channel must be a release of that channel. */
const requireChannel = (version: string, channel: string) =>
  isOnChannel(version, channel)
    ? Effect.void
    : Effect.fail(
        new RemoteInstallError({
          code: "artifacts_invalid",
          message: `The registry names ${version} for the ${channel} channel, which is not a ${channel} release.`,
        }),
      );

/**
 * One updater tick. Nodes go in config order. A Node already on the target
 * gets recorded; a Node behind it waits until the Node before has run the
 * target for the soak time; the first one that may update installs the
 * verified release. The run stops at the first Node that waits, is busy or
 * fails, so a bad release never reaches the next Node.
 */
export const runUpdate = <TContext>(input: {
  readonly config: UpdaterConfig;
  readonly operations: UpdateOperations<TContext>;
  readonly stateFile: string;
}) =>
  Effect.gen(function* () {
    const { config, operations, stateFile } = input;
    const paused = yield* operations.assertNotPaused.pipe(
      Effect.as(false),
      Effect.catchTag("RemoteInstallError", (error) =>
        error.code === "paused" ? Effect.succeed(true) : Effect.fail(error),
      ),
    );
    if (paused) return { nodes: [], paused } satisfies UpdateReport;
    const channel = config.channel ?? "canary";
    const target = yield* operations
      .resolve(channel)
      .pipe(Effect.tap((version) => requireChannel(version, channel)));
    const environment = {
      nodes: config.nodes,
      operations,
      soakMs: (config.soakMinutes ?? DEFAULT_SOAK_MINUTES) * MINUTE_MS,
      staged: yield* Effect.cached(operations.stage(target)),
      stateFile,
      target,
    };
    const state = yield* readState(stateFile);
    const nodes = yield* walk(0, { reports: [], state }, environment);
    return { nodes, paused, target } satisfies UpdateReport;
  }).pipe(Effect.scoped);
