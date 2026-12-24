import { Context, Effect, type FileSystem, Ref } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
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
  BusyRestartRequest,
  checkNodeReady,
  installRemoteNode,
  type InstallReport,
  probeHost,
  readReleaseArtifacts,
  RemoteInstallError,
  withIdleWait,
} from "../install/index.js";

import { nodeProfile, nodeRootText, type UpdaterNode } from "./config/index.js";
import {
  contractArguments,
  runTargetInstaller,
  type UpdateDrain,
} from "./run/index.js";
import { movesBackOrUnclear } from "./run/index.js";

const KEEP_RELEASES = 3;

export const rootOf = (node: UpdaterNode) => {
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
export const channelOf = (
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
export const installOn = ({ drain, manifest, node, version }: Install) =>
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

export const versionOn = (
  node: UpdaterNode,
  environment: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const root = yield* rootOf(node);
    const facts = yield* probeHost({ profile: nodeProfile(node), root });
    return installedVersionOf(facts);
  }).pipe(Effect.provide(channelOf(node, environment)));

export const readyOn = (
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
export const onNode =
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
