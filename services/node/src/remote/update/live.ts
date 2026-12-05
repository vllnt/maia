import { Config, Context, Effect, FileSystem, Layer, Ref } from "effect";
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
import {
  localEnvironment,
  localRemoteCommand,
  type RemoteCommand,
  sshRemoteCommand,
} from "../command/index.js";
import {
  currentManifest,
  type HostFacts,
  type InstallPlan,
  parseRootSpec,
  releaseVersionOf,
  type RootSpec,
} from "../host/index.js";
import {
  assertNotPaused,
  BusyRestartRequest,
  checkNodeReady,
  installRemoteNode,
  type InstallReport,
  probeHost,
  readCrashes,
  readReleaseArtifacts,
  RemoteInstallError,
  rollbackAfterCrashes,
  withIdleWait,
} from "../install/index.js";

import {
  nodeProfile,
  nodeRootText,
  type UpdaterConfig,
  type UpdaterNode,
} from "./config.js";
import {
  contractArguments,
  runTargetInstaller,
  type UpdateDrain,
} from "./contract.js";
import {
  fetchVerifiedRelease,
  NPM_REGISTRY,
  resolveChannelVersion,
} from "./fetch.js";
import {
  installOnMac,
  type MacNode,
  readyOnMac,
  rollBackOnMac,
  selectedOnMac,
} from "./macos/index.js";
import {
  movesBackOrUnclear,
  type StagedInstall,
  type UpdateOperations,
} from "./run.js";
import { runWebStep } from "./web.js";

const KEEP_RELEASES = 3;

export type LivePlatform = ChildProcessSpawner | FileSystem.FileSystem;

const rootOf = (node: UpdaterNode) => {
  const root = parseRootSpec(nodeRootText(node));
  return root === undefined
    ? Effect.fail(
        new RemoteInstallError({
          code: "artifacts_invalid",
          message: `Node ${node.name} has an invalid root.`,
        }),
      )
    : Effect.succeed(root);
};

/**
 * One Node's commands: SSH for a host; the local shell with this process's
 * environment for `local`, so the user manager's session variables carry over.
 */
const channelOf = (
  node: UpdaterNode,
  environment: Readonly<Record<string, string>>,
) =>
  "host" in node
    ? sshRemoteCommand(node.host)
    : localRemoteCommand(environment);

type Install = {
  readonly drain: UpdateDrain;
  readonly manifest: string;
  readonly node: UpdaterNode;
  /** The version the registry check covered; the staged release must carry it. */
  readonly version: string;
};

/**
 * Refuses the fresh install plan when the host moved on after the registry
 * check, e.g. a manual install landed during staging: the plan
 * names the release it replaces, and the update must still move forward from it.
 */
export const forwardOnly =
  (version: string) =>
  (plan: {
    readonly activeManifest: { readonly previous?: string };
    readonly mode: InstallPlan["mode"];
  }): Effect.Effect<void, RemoteInstallError> => {
    const replaced =
      plan.mode === "upgrade" ? plan.activeManifest.previous : undefined;
    return replaced !== undefined &&
      movesBackOrUnclear(version, releaseVersionOf(replaced))
      ? Effect.fail(
          new RemoteInstallError({
            code: "plan_changed",
            message: `The host now runs ${releaseVersionOf(replaced)}, which ${version} does not follow on one channel; nothing was written.`,
          }),
        )
      : Effect.void;
  };

/** The install `installForUpdate` runs in the release an update installs; a test replaces it to see what the update asks for. */
export class NodeInstaller extends Context.Reference<typeof installRemoteNode>(
  "@maiaos/node/remote/update/NodeInstaller",
  {
    defaultValue: () => installRemoteNode,
  },
) {}

/**
 * Checks the staged release, then hands the install to that release's own
 * installer, so the units on the host are the ones the installed release
 * renders (ZU1a-2b).
 */
const installOn = ({ drain, manifest, node, version }: Install) =>
  Effect.gen(function* () {
    const runtime = node.runtime ?? process.execPath;
    const artifacts = yield* readReleaseArtifacts({
      releaseManifest: manifest,
      runtime,
    });
    if (artifacts.maiaVersion !== version) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "artifacts_invalid",
          message: `The staged release says ${artifacts.maiaVersion}, not the verified ${version}.`,
        }),
      );
    }
    return yield* runTargetInstaller({
      call: contractArguments({
        drain,
        keep: KEEP_RELEASES,
        manifest,
        node,
        runtime,
      }),
      manifest,
      runtime,
      version,
    });
  });

/**
 * Runs an install whose drain gives a busy Node `idleWait` to go idle, or
 * restarts it while busy when `restartBusy` is true. The answer comes with the
 * count of Sessions that were busy when the drain went ahead.
 */
export const withDrain = <TValue, TError, TContext>(
  install: Effect.Effect<TValue, TError, TContext>,
  { idleWait, restartBusy }: UpdateDrain,
): Effect.Effect<readonly [TValue, number], TError, TContext> =>
  Effect.gen(function* () {
    const cut = yield* Ref.make(0);
    const answered = yield* install.pipe(
      withIdleWait(idleWait),
      Effect.provideService(
        BusyRestartRequest,
        restartBusy ? { cut } : undefined,
      ),
    );
    return [answered, yield* Ref.get(cut)] as const;
  });

/**
 * The install an update hands to the release it installs, run by that
 * release's own code: the plan must still move forward from the release the
 * host runs, and the drain is the update's.
 */
export const installForUpdate = (
  input: Omit<Parameters<typeof installRemoteNode>[0], "accept">,
  drain: UpdateDrain,
): Effect.Effect<
  { readonly busySessions: number; readonly report: InstallReport },
  RemoteInstallError,
  ChildProcessSpawner | FileSystem.FileSystem | RemoteCommand
> =>
  Effect.gen(function* () {
    const install = yield* Effect.service(NodeInstaller);
    const [report, busySessions] = yield* withDrain(
      install({ ...input, accept: forwardOnly(input.artifacts.maiaVersion) }),
      drain,
    );
    return { busySessions, report };
  });

/** The version of the release a probe found active; undefined when none is. */
export const installedVersionOf = (facts: HostFacts): string | undefined => {
  const active = currentManifest(facts)?.active;
  return active === undefined ? undefined : releaseVersionOf(active);
};

const versionOn = (
  node: UpdaterNode,
  environment: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const root = yield* rootOf(node);
    const facts = yield* probeHost({ profile: nodeProfile(node), root });
    return installedVersionOf(facts);
  }).pipe(Effect.provide(channelOf(node, environment)));

const readyOn = (
  node: UpdaterNode,
  version: string,
  environment: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const root = yield* rootOf(node);
    return yield* checkNodeReady({
      profile: nodeProfile(node),
      root,
      version,
    });
  }).pipe(Effect.provide(channelOf(node, environment)));

/** Runs a crash-loop operation of the install path on one Node, over its own channel. */
const onNode =
  <TValue>(
    operation: (input: {
      readonly profile: string;
      readonly root: RootSpec;
    }) => Effect.Effect<TValue, RemoteInstallError, RemoteCommand>,
  ) =>
  (node: UpdaterNode, environment: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const root = yield* rootOf(node);
      return yield* operation({ profile: nodeProfile(node), root });
    }).pipe(Effect.provide(channelOf(node, environment)));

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
 * watch does not run on macOS yet: it reports no crash, and the ready check
 * after an install rolls back a release that never gets ready.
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
    crashes: () => Effect.succeed([]),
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
