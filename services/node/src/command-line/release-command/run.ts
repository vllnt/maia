import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import { Effect, type FileSystem, Layer, type Stdio } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  type FreeSpace,
  freeSpaceLayer,
  homeOf,
  installRelease,
  installReleaseFromArchive,
  layoutOf,
  listUpdates,
  readStatus,
  releaseHttpClientLayer,
  type ReleaseLayout,
  type ReleaseSource,
  releaseSourceLayer,
  useRelease,
} from "../../release/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { ReleaseCommandLine } from "./input/index.js";
import {
  envelope,
  type NodeReleaseResult,
  type RootOverride,
} from "./result.js";
import { updateResult } from "./update.js";

export type ReleaseServices =
  | ChildProcessSpawner
  | FileSystem.FileSystem
  | FreeSpace
  | ReleaseSource
  | Stdio.Stdio;

const statusResult = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const { incomplete, installed, selection } = yield* readStatus(layout);
    const unfinished = (yield* listUpdates(layout))
      .filter(({ phase }) => phase === "applying")
      .map(({ id, to }) => ({ id, to }));
    return envelope("release.status", {
      incomplete,
      installed: installed.map(({ version }) => version),
      ...(unfinished.length === 0 ? {} : { unfinished }),
      ...(selection === undefined
        ? {}
        : {
            selected: {
              interpreter: selection.interpreter,
              ...(selection.previous === undefined
                ? {}
                : { previous: selection.previous }),
              profile: selection.profile,
              version: selection.current,
            },
          }),
    });
  });

const installResult = (
  layout: ReleaseLayout,
  command: Extract<ReleaseCommandLine, { command: "release-install" }>,
  platform: string,
) =>
  (command.archive === undefined
    ? installRelease({
        layout,
        listUpdates,
        platform,
        request: command.request,
      })
    : installReleaseFromArchive({
        archive: command.archive,
        layout,
        listUpdates,
        platform,
        version: command.request,
      })
  ).pipe(
    Effect.map(({ alreadyInstalled, pruned, record }) =>
      envelope("release.install", {
        alreadyInstalled,
        ...(pruned === undefined ? {} : { pruned }),
        version: record.version,
      }),
    ),
  );

const useResult = (
  layout: ReleaseLayout,
  command: Extract<ReleaseCommandLine, { command: "release-use" }>,
  root: RootOverride,
) =>
  useRelease({
    confirmation: command.confirmation,
    interpreter: process.execPath,
    layout,
    profile: command.profile,
    target: command.target,
    ...root,
  }).pipe(
    Effect.map(({ applied, plan, pruned, restored }) =>
      envelope("release.use", {
        applied,
        plan,
        ...(pruned === undefined ? {} : { pruned }),
        ...(restored === undefined ? {} : { restored }),
      }),
    ),
  );

/** Runs one parsed release command against the Maia home. */
export const runReleaseCommand = (
  command: ReleaseCommandLine,
  options: {
    readonly home?: string;
    /** `<os>-<arch>` of the machine; the running one when absent. */
    readonly platform?: string;
    readonly runtimeRootOverride?: string;
  },
): Effect.Effect<NodeReleaseResult, NodeRuntimeError, ReleaseServices> =>
  Effect.gen(function* () {
    const layout = layoutOf(yield* homeOf(options.home));
    const platform = options.platform ?? `${process.platform}-${process.arch}`;
    const root: RootOverride =
      options.runtimeRootOverride === undefined
        ? {}
        : { runtimeRootOverride: options.runtimeRootOverride };
    if (command.command === "release-status")
      return yield* statusResult(layout);
    if (command.command === "release-install") {
      return yield* installResult(layout, command, platform);
    }
    return command.command === "release-update"
      ? yield* updateResult(layout, command, { platform, ...root })
      : yield* useResult(layout, command, root);
  });

/** The real file system, child processes and release downloads. */
export const releaseServicesLayer: Layer.Layer<ReleaseServices> =
  Layer.mergeAll(
    NodeFileSystem.layer,
    freeSpaceLayer,
    NodeChildProcessSpawner.layer.pipe(
      Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
    ),
    releaseSourceLayer.pipe(Layer.provide(releaseHttpClientLayer)),
    NodeStdio.layer,
  );
