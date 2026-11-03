import { Config, Context, Effect, FileSystem, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { releaseHttpClientLayer } from "../../release/index.js";
import { localRemoteCommand, sshRemoteCommand } from "../command/index.js";
import {
  currentManifest,
  type HostFacts,
  type InstallPlan,
  parseRootSpec,
  releaseVersionOf,
} from "../host/index.js";
import {
  assertNotPaused,
  checkNodeReady,
  defaultPauseFile,
  installRemoteNode,
  probeHost,
  readReleaseArtifacts,
  RemoteInstallError,
} from "../install/index.js";

import {
  nodeProfile,
  nodeRootText,
  type UpdaterConfig,
  type UpdaterNode,
} from "./config.js";
import {
  fetchVerifiedRelease,
  NPM_REGISTRY,
  resolveChannelVersion,
} from "./fetch.js";
import { movesBackOrUnclear, type UpdateOperations } from "./run.js";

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
  readonly environment: Readonly<Record<string, string>>;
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

/** The install an update runs; a test replaces it to see what the update asks for. */
export class NodeInstaller extends Context.Reference<typeof installRemoteNode>(
  "@maiaos/node/remote/update/NodeInstaller",
  {
    defaultValue: () => installRemoteNode,
  },
) {}

const installOn = ({ environment, manifest, node, version }: Install) =>
  Effect.gen(function* () {
    const root = yield* rootOf(node);
    const artifacts = yield* readReleaseArtifacts({
      releaseManifest: manifest,
      runtime: node.runtime ?? process.execPath,
    });
    if (artifacts.maiaVersion !== version) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "artifacts_invalid",
          message: `The staged release says ${artifacts.maiaVersion}, not the verified ${version}.`,
        }),
      );
    }
    const install = yield* Effect.service(NodeInstaller);
    const report = yield* install({
      accept: forwardOnly(version),
      artifacts,
      request: {
        host: "host" in node ? node.host : "local",
        keepReleases: KEEP_RELEASES,
        profile: nodeProfile(node),
      },
      root,
    });
    return { instanceId: report.ready.hello.status.instanceId };
  }).pipe(Effect.provide(channelOf(node, environment)));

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
 * The variables a local Node's scripts may see: what `systemctl --user`
 * and the shell need, and nothing else, so tokens in the updater's own
 * environment never reach a script.
 */
const LOCAL_VARIABLES = [
  "DBUS_SESSION_BUS_ADDRESS",
  "HOME",
  "LANG",
  "LOGNAME",
  "PATH",
  "SHELL",
  "USER",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME",
] as const;

const localEnvironment = Effect.forEach(LOCAL_VARIABLES, (name) =>
  Config.option(Config.String(name)).pipe(
    Effect.map((value) => Option.map(value, (text) => [name, text] as const)),
    Effect.orDie,
  ),
).pipe(
  Effect.map((entries) =>
    Object.fromEntries(entries.flatMap((entry) => Option.toArray(entry))),
  ),
);

/**
 * Every registry request goes through the platform `fetch` with redirects
 * handed back, not followed, so a redirect fails the status check instead of
 * leading anywhere.
 */
const onlyManualRedirects = Effect.provide(releaseHttpClientLayer);

/** The operations on a real machine and the real registry. */
export const liveOperations = (
  config: UpdaterConfig,
): Effect.Effect<
  UpdateOperations<LivePlatform>,
  never,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const environment = yield* localEnvironment;
    const pauseFile = yield* defaultPauseFile;
    const registry = config.registry ?? NPM_REGISTRY;
    return {
      assertNotPaused: assertNotPaused(pauseFile),
      install: (node, manifest, version) =>
        installOn({ environment, manifest, node, version }),
      installedVersion: (node) => versionOn(node, environment),
      ready: (node, version) => readyOn(node, version, environment),
      resolve: (channel) =>
        resolveChannelVersion(registry, channel).pipe(onlyManualRedirects),
      stage: (version) =>
        stageRelease(registry, version).pipe(onlyManualRedirects),
    };
  });
