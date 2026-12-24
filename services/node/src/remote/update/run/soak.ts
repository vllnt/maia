import { Clock, Effect } from "effect";

import { channelOfVersion, compareVersions } from "../../../release/index.js";
import { releaseVersionOf } from "../../host/index.js";
import type { CrashRollback, RemoteInstallError } from "../../install/index.js";
import type { UpdaterNode } from "../config/index.js";
import {
  type NodeState,
  stateKey,
  type UpdatePolicy,
  withAttempt,
  withNode,
  withoutAttempt,
  withoutBusy,
  withoutWatch,
  withRolledBack,
  writeState,
} from "../state/index.js";

import {
  afterInstall,
  afterInstallError,
  type BusyPlan,
  busyPlan,
  type CrashRule,
  describeError,
  type Environment,
  installCall,
  type Position,
  repairNote,
  type Step,
  stopped,
  type UpdateOperations,
  waitToCap,
} from "./install.js";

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

export const installStaged = <TContext>(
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

export const probe = <TContext>(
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
export const seen = (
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
export const settle = (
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
export const reconcile = (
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
export const gate = <TContext>(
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
export const afterCrashRollback = (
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
export const rollbackFailed = (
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
