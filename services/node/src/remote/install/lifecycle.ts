import { Effect } from "effect";

import type { RemoteCommand } from "../command/index.js";
import {
  assessRoot,
  currentManifest,
  type HostFacts,
  type InstallManifest,
  planRollback,
  releaseVersionOf,
  renderActivateScript,
  renderUninstallScript,
  type RootSpec,
  type ServiceDefinition,
  serviceLocation,
} from "../host/index.js";

import { RemoteInstallError } from "./error.js";
import {
  awaitNodeReady,
  keyValues,
  listedValues,
  probeHost,
  type ReadyReport,
  runStep,
  timed,
  withInstallLock,
} from "./steps.js";

export type RollbackReport = {
  readonly from: string;
  readonly ready: ReadyReport;
  readonly readyMs: number;
  readonly to: string;
};

export type UninstallReport = {
  readonly remaining: readonly string[];
  readonly removed: readonly string[];
};

type Installed = {
  readonly facts: HostFacts;
  readonly manifest: InstallManifest;
};

const notInstalled = (facts: HostFacts, message: string) =>
  new RemoteInstallError({ code: "not_installed", facts, message });

const requireUsableRoot = (facts: HostFacts) => {
  const blockers = assessRoot(facts);
  return blockers.length === 0
    ? Effect.succeed(facts)
    : Effect.fail(
        new RemoteInstallError({
          blockers,
          code: "blocked",
          facts,
          message: `${facts.root} is not a usable Maia root.`,
        }),
      );
};

/**
 * Probes the host and requires a usable root inside the remote home that
 * holds a readable install of this profile.
 */
const probeInstalled = (input: {
  readonly profile: string;
  readonly root: RootSpec;
}): Effect.Effect<Installed, RemoteInstallError, RemoteCommand> =>
  probeHost(input).pipe(
    Effect.flatMap(requireUsableRoot),
    Effect.flatMap((facts) => {
      const manifest = currentManifest(facts);
      if (manifest === undefined) {
        return Effect.fail(
          notInstalled(facts, `${facts.root} holds no readable Maia install.`),
        );
      }
      return manifest.profile === input.profile
        ? Effect.succeed({ facts, manifest })
        : Effect.fail(
            notInstalled(
              facts,
              `${facts.root} holds profile ${manifest.profile}, not ${input.profile}.`,
            ),
          );
    }),
  );

const activateTarget = (
  installed: Installed,
  target: {
    readonly manifest: InstallManifest;
    readonly service: ServiceDefinition;
  },
  nonce: string,
) => {
  const active = target.manifest.active ?? "";
  return runStep(
    "Activate",
    renderActivateScript({
      description: `Maia Node ${target.manifest.profile} ${active}`,
      manifest: target.manifest,
      nonce,
      root: installed.facts.root,
      service: target.service,
    }),
  ).pipe(
    Effect.andThen(
      timed(awaitNodeReady(target.service, releaseVersionOf(active))),
    ),
  );
};

/** The lock for a step that changes an existing install: compare-and-set. */
const lockOf = (installed: Installed) => ({
  ...(installed.facts.manifest === undefined
    ? {}
    : { probedManifest: installed.facts.manifest }),
  root: installed.facts.root,
});

/**
 * Points the service back at the previous release (its files stay installed
 * and activation re-verifies them) and waits for that Node to be ready.
 * Rolling back across a database migration needs the RL4 backup restore;
 * the older Node then refuses the newer state and readiness fails closed.
 */
export const rollbackRemoteNode = (input: {
  readonly profile: string;
  readonly root: RootSpec;
}): Effect.Effect<RollbackReport, RemoteInstallError, RemoteCommand> =>
  Effect.gen(function* () {
    const installed = yield* probeInstalled(input);
    const target = planRollback(installed.facts);
    if (target._tag === "Blocked") {
      return yield* Effect.fail(notInstalled(installed.facts, target.message));
    }
    const [ready, readyMs] = yield* withInstallLock(
      lockOf(installed),
      (nonce) => activateTarget(installed, target, nonce),
    );
    return {
      from: target.manifest.previous ?? "",
      ready,
      readyMs,
      to: target.manifest.active ?? "",
    };
  });

const uninstallReport = (stdout: string): UninstallReport => ({
  remaining: (keyValues(stdout).get("remaining") ?? "")
    .split(" ")
    .filter((entry) => entry.length > 0),
  removed: listedValues(stdout, "removed"),
});

/**
 * Stops and disables the unit and removes what the manifest lists, nothing
 * more. Without `purge` the profile's state stays; with it the profile
 * directory goes too, and so does an empty root that Maia created.
 */
export const uninstallRemoteNode = (input: {
  readonly profile: string;
  readonly purge: boolean;
  readonly root: RootSpec;
}): Effect.Effect<UninstallReport, RemoteInstallError, RemoteCommand> =>
  Effect.gen(function* () {
    const installed = yield* probeInstalled(input);
    const { facts, manifest } = installed;
    const location = serviceLocation({
      home: facts.home,
      profile: manifest.profile,
      root: facts.root,
    });
    const result = yield* withInstallLock(lockOf(installed), (nonce) =>
      runStep(
        "Uninstall",
        renderUninstallScript({
          location,
          manifest,
          nonce,
          purge: input.purge,
          root: facts.root,
        }),
      ),
    );
    return uninstallReport(result.stdout);
  });
