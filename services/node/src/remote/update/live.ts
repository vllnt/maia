import { Config, Effect, FileSystem, Layer } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  layoutOf,
  releaseHttpClientLayer,
  releaseSourceLayer,
} from "../../release/index.js";
import {
  type ServiceManager,
  serviceManagerLayer,
} from "../../service/index.js";
import { localEnvironment, type RemoteCommand } from "../command/index.js";
import {
  assertNotPaused,
  readCrashes,
  RemoteInstallError,
  rollbackAfterCrashes,
} from "../install/index.js";

import {
  nodeProfile,
  type UpdaterConfig,
  type UpdaterNode,
} from "./config/index.js";
import {
  fetchVerifiedRelease,
  NPM_REGISTRY,
  resolveChannelVersion,
} from "./fetch/index.js";
import {
  channelOf,
  installOn,
  onNode,
  readyOn,
  rootOf,
  versionOn,
} from "./install.js";
import {
  crashesOnMac,
  installOnMac,
  type MacNode,
  readyOnMac,
  rollBackOnMac,
  selectedOnMac,
} from "./macos/index.js";
import type { StagedInstall, UpdateOperations } from "./run/index.js";
import { runWebStep } from "./run/index.js";

export type LivePlatform = ChildProcessSpawner | FileSystem.FileSystem;

const stageRelease = (registry: string, version: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "maia-update-" })
      .pipe(
        Effect.mapError(
          () =>
            new RemoteInstallError({
              code: "artifacts_invalid",
              message: "Could not create a staging directory.",
            }),
        ),
      );
    return yield* fetchVerifiedRelease({ directory, registry, version });
  });

/**
 * Every registry request goes through the platform `fetch` with redirects
 * handed back, not followed, so a redirect fails the status check instead of
 * leading anywhere.
 */
const onlyManualRedirects = Effect.provide(releaseHttpClientLayer);

/** The GitHub release source the web step fetches its archive from, over the same redirect rule. */
const webSource = releaseSourceLayer.pipe(
  Layer.provide(releaseHttpClientLayer),
);

/** The web step on a real machine: it reads the digest from the Node package that `stage` fetches and takes the web file from the release source. */
const webStep =
  (
    stage: UpdateOperations<LivePlatform>["stage"],
    configFile: string,
  ): NonNullable<UpdateOperations<LivePlatform>["web"]> =>
  (request) =>
    runWebStep({ ...request, configFile, stage: stage(request.version) }).pipe(
      Effect.provide(webSource),
    );

/** The signed-in user a macOS Node runs as; `uid` is absent where the system names none. */
type MacUser = { readonly home: string; readonly uid?: number };

/**
 * The Maia home of a `local` Node on macOS as an absolute path (`~/` is the
 * user's home) and the user's launchd domain. Without a user id there is no
 * domain to reach, so the updater refuses the Node.
 */
const macNodeOf = (
  node: UpdaterNode,
  { home, uid }: MacUser,
): Effect.Effect<MacNode, RemoteInstallError> =>
  uid === undefined || uid < 0
    ? Effect.fail(
        new RemoteInstallError({
          code: "blocked",
          message:
            "The system names no id for the signed-in user, so the updater cannot reach the profile's launchd service.",
        }),
      )
    : Effect.map(rootOf(node), (root) => ({
        layout: layoutOf(
          root.kind === "home" ? [home, ...root.segments].join("/") : root.path,
        ),
        profile: nodeProfile(node),
        uid,
        userHome: home,
      }));

/** What the updater asks of one Node; the machine and the Node decide how. */
type NodeOperations = Pick<
  UpdateOperations<LivePlatform>,
  "crashes" | "install" | "installedVersion" | "ready" | "rollBackCrashed"
>;

/** The operations of a Node that `maia-node remote install` installed: an SSH Node, or a `local` one on Linux. */
const linuxOperations = (
  environment: Readonly<Record<string, string>>,
): NodeOperations => {
  const crashesOn = onNode(readCrashes);
  const rollbackOn = onNode(rollbackAfterCrashes);
  return {
    crashes: (node) => crashesOn(node, environment),
    install: (node, { manifest, version, ...drain }) =>
      installOn({ drain, manifest, node, version }),
    installedVersion: (node) => versionOn(node, environment),
    ready: (node, version) => readyOn(node, version, environment),
    rollBackCrashed: (node) => rollbackOn(node, environment),
  };
};

/**
 * The Node operations of a `local` Node on macOS: `release install` and
 * `release update` through the home's launcher and the launchd service of
 * the profile (see `installOnMac`), in place of the Linux install. An SSH Node
 * keeps the Linux operations whatever machine runs the updater. The crash
 * watch reads the unclean starts the profile's journal records.
 */
const macOperations = (
  environment: Readonly<Record<string, string>>,
  user: MacUser,
): NodeOperations => {
  const onMac =
    <TValue>(
      operation: (
        node: MacNode,
      ) => Effect.Effect<
        TValue,
        RemoteInstallError,
        FileSystem.FileSystem | RemoteCommand | ServiceManager
      >,
    ) =>
    (node: UpdaterNode) =>
      macNodeOf(node, user).pipe(
        Effect.flatMap(operation),
        Effect.provide(channelOf(node, environment)),
        Effect.provide(serviceManagerLayer),
      );
  return {
    crashes: onMac(crashesOnMac),
    install: (node: UpdaterNode, release: StagedInstall) =>
      onMac((mac) => installOnMac(mac, release))(node),
    installedVersion: onMac(selectedOnMac),
    ready: (node: UpdaterNode, version: string) =>
      onMac((mac) => readyOnMac(mac, version))(node),
    rollBackCrashed: onMac(rollBackOnMac),
  };
};

/** Sends each Node to the operations of its kind. */
const byKind = (
  isMac: (node: UpdaterNode) => boolean,
  mac: NodeOperations,
  linux: NodeOperations,
): NodeOperations => {
  const of = (node: UpdaterNode) => (isMac(node) ? mac : linux);
  return {
    crashes: (node) => of(node).crashes(node),
    install: (node, release) => of(node).install(node, release),
    installedVersion: (node) => of(node).installedVersion(node),
    ready: (node, version) => of(node).ready(node, version),
    rollBackCrashed: (node) => of(node).rollBackCrashed(node),
  };
};

/** The machine the updater runs on, read here alone: its platform and the signed-in user's id. */
const thisMachine = Effect.sync(() => {
  const uid = process.getuid?.();
  return {
    platform: process.platform,
    ...(uid === undefined ? {} : { uid }),
  };
});

/** The operations of each Node: through launchd for a `local` Node on macOS, else the Linux install. */
const nodeOperations = (
  environment: Readonly<Record<string, string>>,
  platform?: string,
) =>
  Effect.gen(function* () {
    const { platform: own, ...user } = yield* thisMachine;
    const home = yield* Config.String("HOME").pipe(Effect.orDie);
    return byKind(
      (node) => (platform ?? own) === "darwin" && "local" in node,
      macOperations(environment, { home, ...user }),
      linuxOperations(environment),
    );
  });

/**
 * The operations on a real machine and the real registry, for the config read
 * from `configFile`. `pauseFiles` are the kill switches of the profile whose
 * files the tick uses; `platform` is the machine's (this one's when absent),
 * whose `local` Node on macOS updates through its launchd service.
 */
export const liveOperations = (
  config: UpdaterConfig,
  configFile: string,
  options: {
    readonly pauseFiles: readonly string[];
    readonly platform?: string;
  },
): Effect.Effect<
  UpdateOperations<LivePlatform>,
  never,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const environment = yield* localEnvironment;
    const registry = config.registry ?? NPM_REGISTRY;
    const stage = (version: string) =>
      stageRelease(registry, version).pipe(onlyManualRedirects);
    const nodes = yield* nodeOperations(environment, options.platform);
    return {
      ...nodes,
      assertNotPaused: assertNotPaused(options.pauseFiles),
      resolve: (channel) =>
        resolveChannelVersion(registry, channel).pipe(onlyManualRedirects),
      stage,
      web: webStep(stage, configFile),
    };
  });
