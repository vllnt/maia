import { Clock, Duration, Effect, type Scope } from "effect";

import type { CrashRollback, RemoteInstallError } from "../../install/index.js";
import type { UpdaterNode } from "../config/index.js";
import {
  type NodeState,
  stateKey,
  type UpdatePolicy,
  type UpdaterState,
  withNode,
  withoutAttempt,
  withoutBusy,
  withRolledBack,
} from "../state/index.js";

import type { WebReport, WebRequest, WebResult } from "./web.js";

export const MINUTE_MS = 60_000;

/** A request to install a release now holds for a day; after that the run drops it and the person asks again. */
export const REQUEST_LIFETIME_MS = 24 * 60 * MINUTE_MS;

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

export type Step = {
  readonly report: NodeReport;
  readonly state: UpdaterState;
  readonly stop: boolean;
};

/** One Node with the Node before it and the state as the run saw it. */
export type Position = {
  readonly node: UpdaterNode;
  readonly previous?: UpdaterNode;
  readonly state: UpdaterState;
};

/** Crashes that count as a loop: `limit` of them within `windowMinutes`. */
export type CrashRule = {
  readonly limit: number;
  readonly windowMinutes: number;
};

export type Environment<TContext> = {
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

export const stopped = (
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
export const repairNote = (name: string, problem: string): string =>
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

export const afterInstallError = (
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
export const afterInstall = (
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
export const busyPlan = (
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
export const waitToCap = (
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
export const installCall =
  <TContext>(
    node: UpdaterNode,
    { operations, target }: Environment<TContext>,
    manifest: string,
  ) =>
  ({ busyMs, idleWait, restartBusy }: InstallCall) =>
    operations
      .install(node, { idleWait, manifest, restartBusy, version: target })
      .pipe(Effect.map((answer) => ({ answer, busyMs })));

export type BusyPlan = Effect.Success<ReturnType<typeof busyPlan>>;
