import { Effect, FileSystem, Option, Ref } from "effect";

import { readSelection } from "../../../release/index.js";
import { requireService } from "../../../service/index.js";
import type { CrashRollback, RemoteInstallError } from "../../install/index.js";

import { MacNodeAccessReference } from "./access.js";
import {
  failure,
  fromService,
  type InstalledProcess,
  type MacNode,
  type MacPlatform,
  type MacRelease,
  type MacStep,
  type ProcessInfo,
  releaseStep,
  selectedOnMac,
  temporaryOf,
} from "./release.js";
import {
  awaitReady,
  drainRunning,
  selectStopped,
  startSelected,
  switchBack,
} from "./selection.js";
export { MacNodeAccessReference, uncleanStartsIn } from "./access.js";
export {
  type MacNode,
  type MacNodeAccess,
  type MacNodeHello,
  type MacPlatform,
  type MacRelease,
  selectedOnMac,
} from "./release.js";

/**
 * Updates a macOS Node to the release: `release install` while the Node runs,
 * the drain the update asks for, a launchd stop, `release update <version>
 * --yes` on the stopped profile, which records a restore point, then a start
 * (`kickstart -k` when launchd still holds the service) and the wait for the
 * Node to answer ready on the version. A release that migrates the data does
 * so at that start, after its backup. A release that never becomes ready
 * goes back with `release use previous`, which restores that backup when the
 * data migrated.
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
 * launchd stop and a start. `release use previous` restores the migration
 * backup the update's restore point names when the newer build migrated the
 * data, and refuses, changing nothing, when that backup is missing.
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
