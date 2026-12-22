import { Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import {
  activeService,
  assessRoot,
  currentManifest,
  type HostFacts,
  type InstallManifest,
  releaseVersionOf,
  type RootSpec,
  serviceLocation,
  unreadableManifest,
} from "../../host/index.js";
import { awaitNodeReady } from "../health/index.js";
import type { RestoreTarget } from "../restore/index.js";
import { probeHost, RemoteInstallError } from "../step/index.js";

export type Installed = {
  readonly facts: HostFacts;
  readonly manifest: InstallManifest;
};

export const notInstalled = (
  facts: HostFacts,
  message: string,
  remedy?: string,
) =>
  new RemoteInstallError({
    code: "not_installed",
    facts,
    message,
    ...(remedy === undefined ? {} : { remedy }),
  });

/** An `install.json` Maia cannot read is not an absent install: it says how to recover. */
const noReadableInstall = (facts: HostFacts) => {
  if (facts.rootState !== "maia") {
    return notInstalled(facts, `${facts.root} holds no readable Maia install.`);
  }
  const { message, remedy } = unreadableManifest(facts.root);
  return notInstalled(facts, message, remedy);
};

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
export const probeInstalled = (input: {
  readonly profile: string;
  readonly root: RootSpec;
}): Effect.Effect<Installed, RemoteInstallError, RemoteCommand> =>
  probeHost(input).pipe(
    Effect.flatMap(requireUsableRoot),
    Effect.flatMap((facts) => {
      const manifest = currentManifest(facts);
      if (manifest === undefined) return Effect.fail(noReadableInstall(facts));
      return manifest.profile === input.profile
        ? Effect.succeed({ facts, manifest })
        : Effect.fail(
            notInstalled(
              facts,
              `${facts.root} holds another profile than ${input.profile}.`,
            ),
          );
    }),
  );

/** The lock for a step that changes an existing install: compare-and-set. */
export const lockOf = (installed: Installed) => ({
  ...(installed.facts.manifest === undefined
    ? {}
    : { probedManifest: installed.facts.manifest }),
  root: installed.facts.root,
});

/**
 * Waits for the profile's active release to be a ready, hard-contained Node
 * at `version` and returns the process it answered with, so a caller can
 * tell a restart from a Node that kept running.
 */
export const checkNodeReady = (input: {
  readonly profile: string;
  readonly root: RootSpec;
  readonly version: string;
}): Effect.Effect<
  { readonly instanceId: string },
  RemoteInstallError,
  RemoteCommand
> =>
  Effect.gen(function* () {
    const installed = yield* probeInstalled(input);
    const service = activeService(installed.facts);
    const active = installed.manifest.active ?? "";
    if (service === undefined || releaseVersionOf(active) !== input.version) {
      return yield* Effect.fail(
        new RemoteInstallError({
          code: "not_ready",
          message: `The active release is not ${input.version}.`,
        }),
      );
    }
    const ready = yield* awaitNodeReady(service, input.version);
    return { instanceId: ready.hello.status.instanceId };
  });

/** Where the active release's unit, state and ledger live, and what the restore runs on. */
export const locationOf = ({ facts, manifest }: Installed) => ({
  runtime: manifest.releases.find(({ id }) => id === manifest.active)?.runtime,
  service: serviceLocation({
    home: facts.home,
    profile: manifest.profile,
    root: facts.root,
  }),
});

/** What the restore and the database check run on. */
export const restoreTargetFor = (installed: Installed): RestoreTarget => {
  const { runtime, service } = locationOf(installed);
  return {
    root: installed.facts.root,
    runtimeDirectory: `${installed.facts.root}/runtime/${runtime ?? ""}`,
    service,
  };
};
