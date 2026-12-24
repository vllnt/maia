import { Clock, Effect, type FileSystem, type Scope } from "effect";

import { channelOfVersion } from "../../../release/index.js";
import { releaseVersionOf } from "../../host/index.js";
import { type CrashRollback, RemoteInstallError } from "../../install/index.js";
import type { UpdaterNode } from "../config/index.js";
import {
  stateKey,
  type UpdaterState,
  withNode,
  withoutBusy,
  withoutRequest,
  withoutRollback,
  withoutWatch,
  writeState,
} from "../state/index.js";

import {
  describeError,
  type Environment,
  type NodeOutcome,
  type NodeReport,
  type Position,
  repairNote,
  REQUEST_LIFETIME_MS,
  type Step,
  stopped,
} from "./install.js";
import {
  afterCrashRollback,
  crashLoop,
  gate,
  installStaged,
  probe,
  reconcile,
  rollbackFailed,
  seen,
  settle,
} from "./soak.js";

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
export type Progress = {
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
export const walk = <TContext>(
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
export const requireChannel = (version: string, channel: string) =>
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
export const orphanEntries = (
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
export const repairsOwed = (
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
export const afterRequestedRollback = (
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
