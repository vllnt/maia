import { Clock, Duration, Effect, type FileSystem, type Scope } from "effect";

import { channelOfVersion, compareVersions } from "../../../release/index.js";
import { releaseVersionOf } from "../../host/index.js";
import { type CrashRollback, RemoteInstallError } from "../../install/index.js";
import {
  DEFAULT_BUSY_RESTART_MINUTES,
  DEFAULT_CRASH_LIMIT,
  DEFAULT_CRASH_WINDOW_MINUTES,
  DEFAULT_IDLE_WAIT_MINUTES,
  DEFAULT_SOAK_MINUTES,
  type UpdaterConfig,
  type UpdaterNode,
} from "../config/index.js";
import { policyPathOf, readPolicy, type UpdatePolicy } from "../state/index.js";
import {
  type NodeState,
  noWeb,
  readState,
  stateKey,
  type UpdaterState,
  withAttempt,
  withNode,
  withoutAttempt,
  withoutBusy,
  withoutRequest,
  withoutRollback,
  withoutWatch,
  withRolledBack,
  writeState,
} from "../state/index.js";

import type { WebReport, WebRequest, WebResult } from "./web.js";

const MINUTE_MS = 60_000;

/** A request to install a release now holds for a day; after that the run drops it and the person asks again. */
const REQUEST_LIFETIME_MS = 24 * 60 * MINUTE_MS;

/**
 * What one updater run did to a Node. `busy` covers a drain that timed out and
 * a pause set mid-run. `available` means the Node needs the release and the
 * update policy leaves its install to a person.
 */
export type NodeOutcome =
  "available" | "busy" | "current" | "failed" | "held" | "updated" | "waiting";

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
  /** What the web step did; absent when the run had no web step to carry out. */
  readonly web?: WebReport;
};

/** The instance a Node answered as; a new one, or none, means it restarted. */
export type ProcessInfo = { readonly instanceId: string };

/** What an install gives back: the process that answered ready and, after a restart while busy, the count of busy Sessions. */
export type InstalledProcess = ProcessInfo & {
  readonly busySessions?: number;
};

/** What one install needs besides the Node. */
export type StagedInstall = {
  /**
   * How long a Node with a busy Session gets to become idle before the
   * install defers as `busy`; zero defers at the first busy check.
   */
  readonly idleWait: Duration.Duration;
  /** The staged release manifest. */
  readonly manifest: string;
  /** True once the Node has stayed busy for the whole cap: the install restarts it while Sessions are still busy. */
  readonly restartBusy: boolean;
  /** The version the staged release must carry. */
  readonly version: string;
};

/** The places the run touches the world; tests supply their own. */
export type UpdateOperations<TContext = never> = {
  /** Fails with code `paused` while a pause holds updates on this machine. */
  readonly assertNotPaused: Effect.Effect<void, RemoteInstallError, TContext>;
  /**
   * The crashes the Node's supervisor recorded since its release last
   * switched, as epoch seconds on the Node's own clock.
   */
  readonly crashes: (
    node: UpdaterNode,
  ) => Effect.Effect<readonly number[], RemoteInstallError, TContext>;
  /**
   * Installs the staged release on one Node, draining and rolling back as
   * install does. Gives the process that answered ready.
   */
  readonly install: (
    node: UpdaterNode,
    release: StagedInstall,
  ) => Effect.Effect<InstalledProcess, RemoteInstallError, TContext>;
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
  /**
   * Returns a crashed Node to its last good release, restoring the database
   * backup its update made and keeping aside what the new release wrote.
   */
  readonly rollBackCrashed: (
    node: UpdaterNode,
  ) => Effect.Effect<CrashRollback, RemoteInstallError, TContext>;
  /** Downloads and verifies a version; the scope owns the staging directory. */
  readonly stage: (
    version: string,
  ) => Effect.Effect<string, RemoteInstallError, Scope.Scope | TContext>;
  /**
   * Puts the web app of the release the local Node runs live. Absent, the run
   * has no web step. It never fails: a failure ends in its result. It stages
   * the release itself through `stage`, which keeps `TContext` out of its input.
   */
  readonly web?: (
    request: WebRequest,
  ) => Effect.Effect<WebResult, never, Scope.Scope | TContext>;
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

/** Crashes that count as a loop: `limit` of them within `windowMinutes`. */
type CrashRule = { readonly limit: number; readonly windowMinutes: number };

type Environment<TContext> = {
  /** How long a Node may stay busy before the update restarts it anyway; 0 never does. */
  readonly busyRestartMs: number;
  readonly crash: CrashRule;
  readonly idleWait: Duration.Duration;
  readonly nodes: readonly UpdaterNode[];
  readonly operations: UpdateOperations<TContext>;
  /** What the run does with a release a Node needs: install it, or leave it for a person. */
  readonly policy: UpdatePolicy;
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

/** The failure as the report and the next tick show it: its message, detail and remedy. */
export const describeError = ({
  code,
  detail,
  message,
  remedy,
}: RemoteInstallError): string =>
  [`${code}: ${message}`, detail, remedy]
    .filter((part) => part !== undefined)
    .join(" ");

type BusyRecord = NonNullable<NodeState["busy"]>;

/** One install under way: the position, the state with its attempt record, the busy record a deferral keeps, and the target. */
type Attempt = {
  readonly attempted: UpdaterState;
  readonly busy: BusyRecord;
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
 * The step after a failed install. A check before any change that the Node
 * cannot take the target (`held`) holds it with that reason and reports
 * `held`; a rollback that finished holds the target;
 * a failure before the Node changed drops the attempt; any other failure
 * keeps the attempt record, so the next run reconciles it and never installs
 * the same target on a Node whose state it cannot vouch for. A failure with a
 * remedy also keeps its text as the Node's repair record.
 */
/** The failure with the step that closes its repair. */
const repairNote = (name: string, problem: string): string =>
  `${problem} Once the Node is repaired, run 'maia-node remote update --config <updater.json> --repaired ${name}' to let updates go on.`;

/** A target a check held before any change: the Node keeps its state, and the record names the target and the reason. */
const heldStep = (position: Position, target: string, reason: string): Step => {
  const key = stateKey(position.node);
  const held = { reason, version: target };
  const state = withNode(withoutBusy(position.state, key), key, {
    failed: target,
    held,
  });
  return stopped({ ...position, state }, "held", reason);
};

const afterInstallError = (
  attempt: Attempt,
  error: RemoteInstallError,
): Step => {
  const { attempted, busy, position, target } = attempt;
  const { node, state } = position;
  const key = stateKey(node);
  const failed = (next: UpdaterState, detail = describeError(error)) =>
    stopped({ ...position, state: next }, "failed", detail);
  if (error.code === "paused") return stopped(position, "busy", error.code);
  if (error.code === "busy") {
    return stopped(
      { ...position, state: withNode(state, key, { busy }) },
      "busy",
      error.code,
    );
  }
  if (error.held === true) return heldStep(position, target, error.message);
  if (error.code === "rolled_back") {
    return failed(
      withRolledBack(withoutBusy(withoutAttempt(state, key), key), key, {
        failed: target,
      }),
    );
  }
  if (BEFORE_CHANGES.has(error.code)) return failed(state);
  if (error.remedy === undefined) return failed(attempted);
  const text = repairNote(node.name, describeError(error));
  return failed(withNode(attempted, key, { repair: { text } }), text);
};

/** What the report adds for a Node restarted while busy; nothing when the install found no busy Session. */
const restartNote = (
  busySessions: number | undefined,
  busyMs: number,
): { readonly detail?: string } =>
  busySessions === undefined
    ? {}
    : {
        detail: `restarted while busy after ${String(Math.floor(busyMs / MINUTE_MS))} minutes (busy Sessions: ${String(busySessions)}); those Sessions resume with a note`,
      };

/** The Node's record once an install reached ready. */
const afterInstall = (
  { node, state }: Position,
  { busySessions, instanceId }: InstalledProcess,
  { busyMs, target }: { readonly busyMs: number; readonly target: string },
) =>
  Effect.map(Clock.currentTimeMillis, (reachedAt): Step => ({
    report: {
      name: node.name,
      outcome: "updated",
      ...restartNote(busySessions, busyMs),
    },
    state: withoutAttempt(
      withoutBusy(
        withNode(state, stateKey(node), {
          instanceId,
          reachedAt,
          version: target,
          watch: target,
        }),
        stateKey(node),
      ),
      stateKey(node),
    ),
    stop: false,
  }));

/** The busy record to keep, the time busy so far (never below zero), whether an earlier run started the count, whether the cap has passed, and the position without another release's record. */
const busyPlan = (
  position: Position,
  {
    busyRestartMs,
    target,
  }: Pick<Environment<unknown>, "busyRestartMs" | "target">,
) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const { node, state } = position;
    const key = stateKey(node);
    const recorded = state.nodes[key]?.busy;
    const first = recorded?.version === target ? recorded : undefined;
    const busyMs = first === undefined ? 0 : Math.max(0, now - first.since);
    return {
      base:
        recorded !== undefined && first === undefined
          ? { ...position, state: withoutBusy(state, key) }
          : position,
      busy: first ?? { since: now, version: target },
      busyMs,
      /** True when an earlier run deferred this release, so the count runs. */
      counted: first !== undefined,
      restartBusy:
        busyRestartMs > 0 && first !== undefined && busyMs >= busyRestartMs,
    };
  });

/**
 * The idle wait to hand the install. When the cap falls inside the idle wait
 * of a run that counts from an earlier deferral, the run hands the time left
 * to the cap, rounded up to the whole minute the installer's contract
 * carries, and `capInside` lets it restart the Node in this same run.
 */
const waitToCap = (
  {
    busyMs,
    counted,
    restartBusy,
  }: {
    readonly busyMs: number;
    readonly counted: boolean;
    readonly restartBusy: boolean;
  },
  {
    busyRestartMs,
    idleWait,
  }: Pick<Environment<unknown>, "busyRestartMs" | "idleWait">,
) => {
  const left = Math.ceil((busyRestartMs - busyMs) / MINUTE_MS) * MINUTE_MS;
  const capInside =
    !restartBusy &&
    counted &&
    busyRestartMs > 0 &&
    left <= Duration.toMillis(idleWait);
  return { capInside, idleWait: capInside ? Duration.millis(left) : idleWait };
};

/** What one install call asks of the drain, and the busy time the report gives if it restarts the Node. */
type InstallCall = {
  readonly busyMs: number;
  readonly idleWait: Duration.Duration;
  readonly restartBusy: boolean;
};

/** One install call with the staged release; the answer comes with the busy time the report gives. */
const installCall =
  <TContext>(
    node: UpdaterNode,
    { operations, target }: Environment<TContext>,
    manifest: string,
  ) =>
  ({ busyMs, idleWait, restartBusy }: InstallCall) =>
    operations
      .install(node, { idleWait, manifest, restartBusy, version: target })
      .pipe(Effect.map((answer) => ({ answer, busyMs })));

type BusyPlan = Effect.Success<ReturnType<typeof busyPlan>>;

/**
 * Installs the target on the Node. A busy deferral after the wait to the cap
 * restarts the Node in this run, once the clock shows the cap has passed and
 * no pause holds; any other outcome is the install's own.
 */
const installOnce = <TContext>(
  position: Position,
  environment: Environment<TContext>,
  { manifest, plan }: { readonly manifest: string; readonly plan: BusyPlan },
) => {
  const call = installCall(plan.base.node, environment, manifest);
  const atCap = (error: RemoteInstallError) =>
    Effect.gen(function* () {
      const again = yield* busyPlan(position, environment);
      if (!again.restartBusy) return yield* Effect.fail(error);
      yield* environment.operations.assertNotPaused;
      return yield* call({ ...again, idleWait: environment.idleWait });
    });
  const { capInside, idleWait } = waitToCap(plan, environment);
  return call({ ...plan, idleWait }).pipe(
    Effect.catchTag("RemoteInstallError", (error) =>
      capInside && error.code === "busy" ? atCap(error) : Effect.fail(error),
    ),
  );
};

const installStaged = <TContext>(
  position: Position,
  environment: Environment<TContext>,
) =>
  Effect.gen(function* () {
    const { staged, stateFile, target } = environment;
    const manifest = yield* staged;
    const plan = yield* busyPlan(position, environment);
    const { base, busy } = plan;
    const attempted = withAttempt(base.state, stateKey(base.node), target);
    yield* writeState(stateFile, attempted);
    return yield* installOnce(position, environment, { manifest, plan }).pipe(
      Effect.flatMap(({ answer, busyMs }) =>
        afterInstall(base, answer, { busyMs, target }),
      ),
      Effect.catchTag("RemoteInstallError", (error) =>
        Effect.succeed(
          afterInstallError({ attempted, busy, position: base, target }, error),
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
  readonly policy: UpdatePolicy;
  /** True while a person's request to install the target on this Node holds; it lifts the policy's hold and nothing else. */
  readonly requested: boolean;
  readonly soakMs: number;
  readonly target: string;
};

/** True once the Node before has run the target for the whole soak time. */
const soakOpen = (
  { previous, state }: Position,
  { now, soakMs, target }: Timing,
): boolean => {
  const before =
    previous === undefined ? undefined : state.nodes[stateKey(previous)];
  return (
    before?.version === target &&
    before.reachedAt !== undefined &&
    now - before.reachedAt >= soakMs
  );
};

const current = ({ node, state }: Position, { now, target }: Timing): Step => ({
  report: { name: node.name, outcome: "current" },
  state: withoutBusy(
    state.nodes[stateKey(node)]?.version === target
      ? state
      : withNode(state, stateKey(node), { reachedAt: now, version: target }),
    stateKey(node),
  ),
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

/**
 * The position with the version the probe found on the Node recorded, from
 * now, unless the record already names it. A person's `node update apply`
 * previews from that record, so every Node a run reads gets one, including a
 * Node whose install the policy, the soak, a busy Node or a held release
 * keeps back.
 */
const seen = (
  position: Position,
  installed: string | undefined,
  now: number,
): Position => {
  const key = stateKey(position.node);
  return installed === undefined ||
    position.state.nodes[key]?.version === installed
    ? position
    : {
        ...position,
        state: withNode(position.state, key, {
          reachedAt: now,
          version: installed,
        }),
      };
};

/**
 * The step of a Node that needs the release while the update policy leaves
 * the install to a person. It installs nothing and does not end the run, so
 * the Nodes after it still get their crash watch.
 */
const withheld = (
  { node, state }: Position,
  { policy, target }: Timing,
): Step => ({
  report: {
    detail: `${target} is available; the update policy is ${policy}, so nothing installs by itself`,
    name: node.name,
    outcome: "available",
  },
  state,
  stop: false,
});

/**
 * The step a Node gets that needs no install now, or undefined when it needs
 * one: it runs the target, the release does not follow its own, the policy
 * leaves the install to a person who has not asked for it, or the Node before
 * it has not soaked yet.
 */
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
  if (timing.policy !== "automatic" && !timing.requested)
    return withheld(position, timing);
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
  const attempt = state.attempts?.[stateKey(node)];
  if (attempt === undefined) return position;
  const cleared = withoutBusy(
    withoutAttempt(state, stateKey(node)),
    stateKey(node),
  );
  return {
    ...position,
    state:
      installed === attempt
        ? withNode(cleared, stateKey(node), {
            reachedAt: now,
            version: attempt,
            watch: attempt,
          })
        : withRolledBack(cleared, stateKey(node), { failed: attempt }),
  };
};

/** The position with the earlier Node's soak record replaced. */
const soakRestart = (
  position: Position,
  previous: UpdaterNode,
  record: NodeState,
): Position => ({
  ...position,
  state: withNode(position.state, stateKey(previous), record),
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
    if (state.nodes[stateKey(previous)]?.instanceId === checked.info.instanceId)
      return;
    const { instanceId } = checked.info;
    return stopped(
      soakRestart(position, previous, { instanceId, reachedAt: now }),
      "waiting",
      `${previous.name} restarted; its soak starts over`,
    );
  });

/** True when `limit` crashes fall within `windowSeconds` of the first of them. */
export const crashLoop = (
  crashes: readonly number[],
  limit: number,
  windowSeconds: number,
): boolean => {
  const times = [...crashes].sort((a, b) => a - b);
  return times.some((time, index) => {
    const last = times[index + limit - 1];
    return last !== undefined && last - time <= windowSeconds;
  });
};

/** The release that crashed in a loop, and the rule that found the loop. */
type Crashed = { readonly rule: CrashRule; readonly version: string };

/** Ends the Node's watch with a failed step that carries `text` and the Node's new record. */
const endWatch = (
  position: Position,
  text: string,
  record: NodeState,
): Step => {
  const key = stateKey(position.node);
  const state = withRolledBack(
    withoutBusy(withoutWatch(position.state, key), key),
    key,
    record,
  );
  return stopped({ ...position, state }, "failed", text);
};

/**
 * The step after a crash-loop rollback. A Node on its last good release holds
 * the crashed version. A database restored from its backup also leaves the
 * newer database aside, so the report stays open as a repair until a person
 * checks it, and what the new release wrote after the backup always shows in it.
 */
const afterCrashRollback = (
  position: Position,
  outcome: CrashRollback,
  { rule, version }: Crashed,
): Step => {
  const text = `Rolled back ${version} to ${releaseVersionOf(outcome.to)} after ${String(rule.limit)} crashes in ${String(rule.windowMinutes)} min.${outcome.restore === undefined ? "" : ` ${outcome.restore}`}`;
  return endWatch(
    position,
    text,
    outcome.restore === undefined
      ? { failed: version }
      : {
          failed: version,
          repair: { text: repairNote(position.node.name, text) },
        },
  );
};

/**
 * A rollback that failed leaves the Node in a state the run cannot vouch for:
 * a repair holds updates until a person checks the Node.
 */
const rollbackFailed = (
  position: Position,
  error: RemoteInstallError,
  when: string,
): Step => {
  const text = repairNote(
    position.node.name,
    `Rolling back ${when} failed: ${describeError(error)}`,
  );
  return endWatch(position, text, { repair: { text } });
};

const checkCrashes = <TContext>(
  position: Position,
  crashed: string,
  { crash, operations }: Environment<TContext>,
): Effect.Effect<Position | Step, never, TContext> => {
  const rollBack = (): Effect.Effect<Step, never, TContext> =>
    operations.rollBackCrashed(position.node).pipe(
      Effect.map((outcome) =>
        afterCrashRollback(position, outcome, {
          rule: crash,
          version: crashed,
        }),
      ),
      Effect.catchTag("RemoteInstallError", (error) =>
        Effect.succeed(rollbackFailed(position, error, "after a crash loop")),
      ),
    );
  return operations.crashes(position.node).pipe(
    Effect.flatMap((times) =>
      crashLoop(times, crash.limit, crash.windowMinutes * 60)
        ? rollBack()
        : Effect.succeed<Position | Step>(position),
    ),
    Effect.catchTag("RemoteInstallError", (error) =>
      Effect.succeed(stopped(position, "failed", describeError(error))),
    ),
  );
};

/**
 * The step that returns a Node to its last good release when it crashed in a
 * loop after its update, or the position, with the watch ended once the soak
 * has run out clean. The watch covers the version the updater installed, and
 * one rollback ends it, so a release the Node returned to never rolls back
 * in turn.
 */
const watchCrashes = <TContext>(
  position: Position,
  installed: string | undefined,
  environment: Environment<TContext>,
): Effect.Effect<Position | Step, never, TContext> =>
  Effect.gen(function* () {
    const { node, state } = position;
    const key = stateKey(node);
    const record = state.nodes[key];
    if (installed === undefined || record?.watch !== installed) return position;
    const checked = yield* checkCrashes(position, installed, environment);
    if ("report" in checked) return checked;
    const now = yield* Clock.currentTimeMillis;
    return record.reachedAt !== undefined &&
      now - record.reachedAt >= environment.soakMs
      ? { ...position, state: withoutWatch(state, key) }
      : position;
  });

/** The Node's request to install a release now, as this run finds it: the position without a request that no longer holds, and what the report says about it. */
type Heard = {
  readonly note?: string;
  readonly position: Position;
  /** True while the request names the target and is under a day old. */
  readonly requested: boolean;
};

/** Why a request no longer holds: the channel names another release, or a day has passed. */
export const staleBecause = (
  request: { readonly at: number; readonly version: string },
  target: string,
  now: number,
): string | undefined => {
  if (request.version !== target) return `the channel now names ${target}`;
  return now - request.at >= REQUEST_LIFETIME_MS
    ? "it is older than a day"
    : undefined;
};

const hear = (position: Position, target: string, now: number): Heard => {
  const key = stateKey(position.node);
  const request = position.state.nodes[key]?.requested;
  if (request === undefined) return { position, requested: false };
  const reason = staleBecause(request, target, now);
  return reason === undefined
    ? { position, requested: true }
    : {
        note: `the request to install ${request.version} was dropped: ${reason}`,
        position: { ...position, state: withoutRequest(position.state, key) },
        requested: false,
      };
};

/** Outcomes that end a request: the Node reached the release, the run failed for the Node (before or after the install began) or rolled the install back, or the release stays back. A request is one attempt; after a failure a person reads the report and asks again. A Node that waits, is busy or still needs a person's go keeps it. */
const ENDS_REQUEST: ReadonlySet<NodeOutcome> = new Set([
  "current",
  "failed",
  "held",
  "updated",
]);

/** The step with the request ended when its outcome ends it, and the note of a request the run dropped added to its report. */
const afterRequest = (
  step: Step,
  key: string,
  note: string | undefined,
): Step => {
  const { detail, outcome } = step.report;
  return {
    ...step,
    report:
      note === undefined
        ? step.report
        : {
            ...step.report,
            detail: detail === undefined ? note : `${detail}; ${note}`,
          },
    state: ENDS_REQUEST.has(outcome)
      ? withoutRequest(step.state, key)
      : step.state,
  };
};

/** The position once the run has read the Node: an unfinished attempt settled, then the version it runs recorded. */
const readOn = (
  position: Position,
  installed: string | undefined,
  now: number,
): Position => seen(reconcile(position, installed, now), installed, now);

/** The step for a target the Node rolled back or the updater held earlier, with the reason of the hold when it has one. */
const heldEarlier = (position: Position, target: string): Step | undefined => {
  const record = position.state.nodes[stateKey(position.node)];
  if (record?.failed !== target) return undefined;
  return stopped(
    position,
    "held",
    record.held?.version === target
      ? record.held.reason
      : "rolled back earlier; waits for a newer release",
  );
};

const stepNode = <TContext>(
  position: Position,
  environment: Environment<TContext>,
  requested: boolean,
) =>
  Effect.gen(function* () {
    const { node } = position;
    const { operations, policy, soakMs, target } = environment;
    const probed = yield* probe(node, operations);
    if ("error" in probed)
      return stopped(position, "failed", describeError(probed.error));
    const now = yield* Clock.currentTimeMillis;
    const settled = readOn(position, probed.version, now);
    const earlier = heldEarlier(settled, target);
    if (earlier !== undefined) return earlier;
    const watched = yield* watchCrashes(settled, probed.version, environment);
    if ("report" in watched) return watched;
    const timing = { now, policy, requested, soakMs, target };
    const quiet = settle(watched, probed.version, timing);
    if (quiet !== undefined) return quiet;
    return (
      (yield* gate(watched, environment)) ??
      (yield* installStaged(watched, environment))
    );
  });

/** The reports of the Nodes the run has passed and the state it has written. */
type Progress = {
  readonly reports: readonly NodeReport[];
  readonly state: UpdaterState;
};

type Walked = { readonly progress: Progress; readonly stop: boolean };

/** One Node's step: what it heard, what it did, and the state written after it. */
const walkNode = <TContext>(
  walked: Walked,
  { index, node }: { readonly index: number; readonly node: UpdaterNode },
  environment: Environment<TContext>,
): Effect.Effect<
  Walked,
  RemoteInstallError,
  FileSystem.FileSystem | Scope.Scope | TContext
> =>
  Effect.gen(function* () {
    const { nodes, stateFile, target } = environment;
    const heard = hear(
      { node, previous: nodes[index - 1], state: walked.progress.state },
      target,
      yield* Clock.currentTimeMillis,
    );
    const step = afterRequest(
      yield* stepNode(heard.position, environment, heard.requested),
      stateKey(node),
      heard.note,
    );
    yield* writeState(stateFile, step.state);
    const reports = [...walked.progress.reports, step.report];
    return { progress: { reports, state: step.state }, stop: step.stop };
  });

/** Steps the Nodes in config order, one after the other in place, until a step stops the run. */
const walk = <TContext>(
  progress: Progress,
  environment: Environment<TContext>,
): Effect.Effect<
  readonly NodeReport[],
  RemoteInstallError,
  FileSystem.FileSystem | Scope.Scope | TContext
> =>
  Effect.reduce(
    environment.nodes,
    (): Walked => ({ progress, stop: false }),
    (walked, node, index) =>
      walked.stop
        ? Effect.succeed(walked)
        : walkNode(walked, { index, node }, environment),
  ).pipe(Effect.map((walked) => walked.progress.reports));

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
 * What an orphan entry holds: an open repair, a rolled-back release or an
 * install under way. The state drops an attempt once it settles, so any
 * attempt left is open. Each says why the tick refuses.
 */
const orphanKind = (state: UpdaterState, key: string): string | undefined => {
  const node = state.nodes[key];
  if (node?.repair !== undefined) return "an open repair";
  if (node?.failed !== undefined) return "a rolled-back release";
  if (node?.rollback !== undefined) return "a rollback request";
  return state.attempts?.[key] === undefined
    ? undefined
    : "an install under way";
};

/**
 * The state entries that hold something but match no configured Node: a
 * key of a bare Node name, or a Node whose host, root or profile was
 * edited or aliased. They may guard a release or a repair, so the tick
 * refuses instead of reading them as absent. Plain records of Nodes no longer
 * configured stay out of the refusal.
 */
const orphanEntries = (
  nodes: readonly UpdaterNode[],
  state: UpdaterState,
): readonly NodeReport[] => {
  const configured = new Set(nodes.map(stateKey));
  return [
    ...new Set([
      ...Object.keys(state.nodes),
      ...Object.keys(state.attempts ?? {}),
    ]),
  ]
    .filter((key) => !configured.has(key))
    .flatMap((key) => {
      const kind = orphanKind(state, key);
      return kind === undefined
        ? []
        : [
            {
              detail: `The updater state keeps ${kind} under '${key}', which matches no configured Node. Check those Nodes, then remove the entries from update-state.json or restore the config. Edit update-state.json only while no update runs: pause or stop the timer first.`,
              name: key,
              outcome: "failed" as const,
            },
          ];
    });
};

/**
 * The Nodes with an open repair, as failed reports with their stored remedy.
 * A repair closes when an operator runs `remote update --repaired`, never
 * on readiness: a restarted unit can answer ready on a lost database.
 */
const repairsOwed = (
  nodes: readonly UpdaterNode[],
  state: UpdaterState,
): readonly NodeReport[] =>
  nodes.flatMap((node) => {
    const repair = state.nodes[stateKey(node)]?.repair;
    return repair === undefined
      ? []
      : [{ detail: repair.text, name: node.name, outcome: "failed" as const }];
  });

/**
 * The step after a rollback a person asked for. The Node returns to its last
 * good release and holds the version it left, as after a crash loop. A restore
 * of the database backup leaves the newer database aside, so the report stays
 * open as a repair until a person checks it, and always lists what the
 * release wrote after the backup.
 */
const afterRequestedRollback = (
  position: Position,
  outcome: CrashRollback,
  from: string,
) =>
  Effect.map(Clock.currentTimeMillis, (reachedAt): Step => {
    const { node, state } = position;
    const key = stateKey(node);
    const text = `Rolled back ${from} to ${releaseVersionOf(outcome.to)} on request.${outcome.restore === undefined ? "" : ` ${outcome.restore}`}`;
    const record = {
      reachedAt,
      version: releaseVersionOf(outcome.to),
      ...(outcome.restore === undefined
        ? {}
        : { repair: { text: repairNote(node.name, text) } }),
    };
    const closed = withoutBusy(
      withoutWatch(withoutRollback(state, key), key),
      key,
    );
    return stopped(
      { ...position, state: withNode(closed, key, record) },
      outcome.restore === undefined ? "held" : "failed",
      text,
    );
  });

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
