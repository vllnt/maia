import { Duration, Effect, Option, Schedule } from "effect";

import {
  readServiceState,
  restartService,
  stopService,
} from "../../../service/index.js";
import { type DrainOptions, RemoteInstallError } from "../../install/index.js";

import { MacNodeAccessReference } from "./access.js";
import {
  failure,
  fromService,
  type MacNode,
  type MacStep,
  NotReadyYet,
  type ProcessInfo,
  READY_DEADLINE,
  READY_POLL,
  releaseStep,
  selectedOnMac,
} from "./release.js";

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
export const awaitReady = (step: MacStep, version: string) =>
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
export const switchBack = (step: MacStep, previous: string) =>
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
export const drainRunning = (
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
 * the previous selection when it moved anyway, then a start. The failure,
 * such as a busy install lock, an unfinished update or data the release
 * cannot read, fails the step (`step_failed`), and the run keeps its record
 * of the attempt.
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
    return yield* Effect.fail(
      failure(
        "step_failed",
        `${version} was not selected (${cause.message}); the Node runs ${previous ?? "its version before"} again.`,
      ),
    );
  });

/** Stops the Node, then selects `version` for its profile with `release update`. */
export const selectStopped = (step: MacStep, change: MacSwitch) =>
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
export const startSelected = (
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
