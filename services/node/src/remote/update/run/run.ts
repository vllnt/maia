import { Clock, Duration, Effect, type FileSystem } from "effect";

import type { RemoteInstallError } from "../../install/index.js";
import {
  DEFAULT_BUSY_RESTART_MINUTES,
  DEFAULT_CRASH_LIMIT,
  DEFAULT_CRASH_WINDOW_MINUTES,
  DEFAULT_IDLE_WAIT_MINUTES,
  DEFAULT_SOAK_MINUTES,
  type UpdaterConfig,
  type UpdaterNode,
} from "../config/index.js";
import { policyPathOf, readPolicy } from "../state/index.js";
import {
  noWeb,
  readState,
  stateKey,
  type UpdaterState,
  withoutRequest,
  withoutRollback,
  withRolledBack,
  writeState,
} from "../state/index.js";

import {
  type CrashRule,
  describeError,
  type Environment,
  MINUTE_MS,
  type NodeReport,
  type Position,
  type Step,
  stopped,
  type UpdateOperations,
  type UpdateReport,
} from "./install.js";
import { probe, rollbackFailed } from "./soak.js";
import {
  afterRequestedRollback,
  orphanEntries,
  type Progress,
  repairsOwed,
  requireChannel,
  walk,
} from "./walk.js";
export {
  describeError,
  type InstalledProcess,
  type NodeOutcome,
  type NodeReport,
  type ProcessInfo,
  type StagedInstall,
  type UpdateOperations,
  type UpdateReport,
} from "./install.js";
export { crashLoop, movesBackOrUnclear } from "./soak.js";
export { staleBecause } from "./walk.js";

type RollbackEnvironment<TContext> = Pick<
  Environment<TContext>,
  "nodes" | "operations" | "stateFile"
>;

/** A Node that no longer runs the version the person saw has nothing to roll back; the request ends there. */
const endRequest = ({ node, state }: Position, from: string): Step => ({
  report: {
    detail: `no longer runs ${from}; the rollback request has ended`,
    name: node.name,
    outcome: "current",
  },
  state: withoutRollback(state, stateKey(node)),
  stop: false,
});

/** Moves the Node back. A failure ends the request and opens a repair, so the run never retries a rollback it cannot vouch for. */
const rollBackMarked = <TContext>(
  position: Position,
  from: string,
  operations: UpdateOperations<TContext>,
) =>
  operations.rollBackCrashed(position.node).pipe(
    Effect.flatMap((outcome) =>
      afterRequestedRollback(position, outcome, from),
    ),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.succeed(
        rollbackFailed(
          {
            ...position,
            state: withoutRollback(position.state, stateKey(position.node)),
          },
          error,
          "on request",
        ),
      ),
    ),
  );

/**
 * Carries out the rollback a person confirmed for a Node. The request stays in
 * the state until the rollback has an outcome. The version gets its
 * rolled-back mark before the Node moves, so a run that dies midway never
 * installs it again.
 */
const carryOutRollback = <TContext>(
  position: Position,
  from: string,
  { operations, stateFile }: RollbackEnvironment<TContext>,
) =>
  Effect.gen(function* () {
    const { node, state } = position;
    const probed = yield* probe(node, operations);
    if ("error" in probed) {
      return stopped(position, "failed", describeError(probed.error));
    }
    if (probed.version !== from) return endRequest(position, from);
    const marked = {
      ...position,
      state: withRolledBack(state, stateKey(node), { failed: from }),
    };
    yield* writeState(stateFile, marked.state);
    return yield* rollBackMarked(marked, from, operations);
  }).pipe(
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.succeed(stopped(position, "failed", describeError(error))),
    ),
  );

/**
 * Carries out every rollback a person confirmed, in config order, before a
 * pause or a release comes up: a pause stops updates, not the way back.
 * Reports the Nodes it moved or ended a request for, and no others.
 */
const carryOutRollbacks = <TContext>(
  progress: Progress,
  environment: RollbackEnvironment<TContext>,
): Effect.Effect<
  readonly NodeReport[],
  RemoteInstallError,
  FileSystem.FileSystem | TContext
> =>
  Effect.reduce(
    environment.nodes,
    () => progress,
    (carried, node, index) =>
      Effect.gen(function* () {
        const { nodes, stateFile } = environment;
        const from = carried.state.nodes[stateKey(node)]?.rollback?.from;
        if (from === undefined) return carried;
        const step = yield* carryOutRollback(
          { node, previous: nodes[index - 1], state: carried.state },
          from,
          environment,
        );
        const state = withoutRequest(step.state, stateKey(node));
        yield* writeState(stateFile, state);
        return { reports: [...carried.reports, step.report], state };
      }),
  ).pipe(Effect.map(({ reports }) => reports));

const isPaused = <TContext>(operations: UpdateOperations<TContext>) =>
  operations.assertNotPaused.pipe(
    Effect.as(false),
    Effect.catchTag("RemoteInstallError", (error) =>
      error.code === "paused" ? Effect.succeed(true) : Effect.fail(error),
    ),
  );

const crashRuleOf = (config: UpdaterConfig): CrashRule => ({
  limit: config.crashLimit ?? DEFAULT_CRASH_LIMIT,
  windowMinutes: config.crashWindowMinutes ?? DEFAULT_CRASH_WINDOW_MINUTES,
});

/** Every entry that holds updates before a tick touches anything. */
const refusals = (nodes: readonly UpdaterNode[], state: UpdaterState) => [
  ...orphanEntries(nodes, state),
  ...repairsOwed(nodes, state),
];

const endedReport = (
  nodes: readonly NodeReport[],
  paused: boolean,
): UpdateReport => ({ nodes, paused });

type UpdateInput<TContext> = {
  readonly config: UpdaterConfig;
  readonly operations: UpdateOperations<TContext>;
  readonly stateFile: string;
};

/**
 * The report of a tick that ends before it looks at a release, or nothing.
 * An entry that holds updates ends it first, then the rollbacks a person
 * confirmed, which run even under a pause, then a pause.
 */
const endedBeforeRelease = <TContext>(
  { config, operations, stateFile }: UpdateInput<TContext>,
  state: UpdaterState,
) =>
  Effect.gen(function* () {
    const refused = refusals(config.nodes, state);
    if (refused.length > 0) return endedReport(refused, false);
    const rolledBack = yield* carryOutRollbacks(
      { reports: [], state },
      { nodes: config.nodes, operations, stateFile },
    );
    if (rolledBack.length > 0) return endedReport(rolledBack, false);
    return (yield* isPaused(operations)) ? endedReport([], true) : undefined;
  });

/** Writes the release the channel named, and when, into the state; the run walks from the state it gives back. */
const recordAvailable = (
  stateFile: string,
  state: UpdaterState,
  found: { readonly channel: string; readonly version: string },
) =>
  Effect.gen(function* () {
    const checked = {
      ...state,
      available: { ...found, checkedAt: yield* Clock.currentTimeMillis },
    };
    yield* writeState(stateFile, checked);
    return checked;
  });

/** The local Node and the release its record names, when no repair or install is under way. */
const settledLocal = (nodes: readonly UpdaterNode[], state: UpdaterState) => {
  const local = nodes.find((node) => "local" in node);
  if (local === undefined) return;
  const key = stateKey(local);
  const record = state.nodes[key];
  const open =
    record?.repair !== undefined || state.attempts?.[key] !== undefined;
  return record?.version === undefined || open
    ? undefined
    : { local, version: record.version };
};

/** Whether the Node answers ready on the release; a failed answer counts as no. */
const answersReady = <TContext>(
  operations: UpdateOperations<TContext>,
  node: UpdaterNode,
  version: string,
) =>
  operations
    .ready(node, version)
    .pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }));

/**
 * The web step, after the Nodes: it runs when the config asks for it, a `local`
 * Node's record names the release it runs with no repair or install under way,
 * and that Node answers ready on it. Neither the update policy nor the soak
 * gates it, since they gated the Node's install already, and nothing it does
 * touches a Node's record. Gives its report, or nothing when it did not run.
 */
const webAfterNodes = <TContext>(input: UpdateInput<TContext>) =>
  Effect.gen(function* () {
    const { config, operations, stateFile } = input;
    const { nodes, web } = config;
    const state = yield* readState(stateFile);
    const settled = settledLocal(nodes, state);
    if (
      web === undefined ||
      operations.web === undefined ||
      settled === undefined
    ) {
      return;
    }
    const { local, version } = settled;
    if (!(yield* answersReady(operations, local, version))) return;
    const previous = state.web ?? noWeb;
    const result = yield* operations.web({
      now: yield* Clock.currentTimeMillis,
      previous,
      version,
      web,
    });
    if (result.web !== previous) {
      yield* writeState(stateFile, { ...state, web: result.web });
    }
    return result.report;
  });

/** Adds the web step to the report of a run that reached its release; a run that stopped before it has none. */
const withWeb = <TContext>(
  input: UpdateInput<TContext>,
  report: UpdateReport,
) =>
  Effect.gen(function* () {
    if (report.target === undefined) return report;
    const web = yield* webAfterNodes(input);
    return web === undefined ? report : { ...report, web };
  });

/**
 * One updater tick. Nodes go in config order. A Node already on the target
 * gets recorded; a Node behind it waits until the Node before has run the
 * target for the soak time; the first one that may update installs the
 * verified release. The run stops at the first Node that waits, is busy or
 * fails, so a bad release never reaches the next Node. A Node that stays busy
 * for `busyRestartMinutes` since the first run that deferred the release is
 * restarted anyway, and the report gives the count of busy Sessions it cut.
 * When the cap falls inside a run's idle wait, that run waits out the time
 * left to it and restarts the Node, so with the shipped 15-minute timer and
 * every default a Node busy since minute 0 restarts at minute 30.
 *
 * A run that resolves a release records it with the time in the state, under
 * every update policy. The policy file (`update-policy`, beside the state) is
 * read after the pause check, so a pause wins. Under `notify` and `manual` the
 * run installs nothing: a Node that needs the release gets the `available`
 * outcome, while the crash watch and the rollbacks go on as under `automatic`.
 *
 * A person's request to install a release now (`requested` in the Node's
 * record) lifts the policy's hold on that Node for its one install, and no
 * other rule: the pause, the order of Nodes and their soak, the refusal of a
 * release that does not follow, the drain and busy rules, the health check, the
 * crash watch and the rollbacks all stay. It holds while it names the release
 * the channel names at this run and is under a day old; otherwise the run
 * drops it and the Node's report says so, so a version the person never saw
 * never installs. It ends when the Node reaches the release, an install fails
 * or rolls back, or a rollback runs; a Node that waits or is busy keeps it.
 * Under `automatic` it changes nothing and ends the same way.
 */
const runNodes = <TContext>(input: UpdateInput<TContext>) =>
  Effect.gen(function* () {
    const { config, operations, stateFile } = input;
    const state = yield* readState(stateFile);
    const ended = yield* endedBeforeRelease(input, state);
    if (ended !== undefined) return ended;
    const channel = config.channel ?? "canary";
    const target = yield* operations
      .resolve(channel)
      .pipe(Effect.tap((version) => requireChannel(version, channel)));
    const found = { channel, version: target };
    const checked = yield* recordAvailable(stateFile, state, found);
    const environment = {
      busyRestartMs:
        (config.busyRestartMinutes ?? DEFAULT_BUSY_RESTART_MINUTES) * MINUTE_MS,
      crash: crashRuleOf(config),
      idleWait: Duration.minutes(
        config.idleWaitMinutes ?? DEFAULT_IDLE_WAIT_MINUTES,
      ),
      nodes: config.nodes,
      operations,
      policy: (yield* readPolicy(policyPathOf(stateFile))).policy,
      soakMs: (config.soakMinutes ?? DEFAULT_SOAK_MINUTES) * MINUTE_MS,
      staged: yield* Effect.cached(operations.stage(target)),
      stateFile,
      target,
    };
    const nodes = yield* walk({ reports: [], state: checked }, environment);
    return { nodes, paused: false, target } satisfies UpdateReport;
  }).pipe(Effect.scoped);

/**
 * One updater tick: the walk over the Nodes (see `runNodes`) and, when it ran
 * to its release and the config names a `web` app, the web step for the
 * release the local Node runs (see `webAfterNodes`). The web step adds a `web`
 * report and a `web` record to the state and changes nothing else: the
 * Nodes' outcomes, their records and the run's exit status stay what they were.
 */
export const runUpdate = <TContext>(input: UpdateInput<TContext>) =>
  runNodes(input).pipe(
    Effect.flatMap((report) => withWeb(input, report)),
    Effect.scoped,
  );
