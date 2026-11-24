import { Effect } from "effect";

import type { RemoteCommand } from "../command/index.js";
import {
  activeService,
  assessRoot,
  currentManifest,
  type HostFacts,
  type InstallManifest,
  MAIA_ROOT_ENTRIES,
  planRollback,
  releaseVersionOf,
  renderActivateScript,
  renderCrashLedgerScript,
  renderUninstallScript,
  type RootSpec,
  type ServiceDefinition,
  serviceLocation,
  unreadableManifest,
} from "../host/index.js";

import { RemoteInstallError } from "./error.js";
import {
  afterRestore,
  requireDatabaseOpens,
  restoreBeforeRollback,
  type RestoreTarget,
} from "./restore.js";
import {
  awaitNodeReady,
  keyValues,
  listedValues,
  NodeHealth,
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

const notInstalled = (facts: HostFacts, message: string, remedy?: string) =>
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
const probeInstalled = (input: {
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
      ...target,
      description: `Maia Node ${target.manifest.profile}`,
      nonce,
      root: installed.facts.root,
    }),
  ).pipe(
    Effect.andThen(
      timed(
        Effect.service(NodeHealth).pipe(
          Effect.flatMap((health) =>
            health.awaitReady(target.service, releaseVersionOf(active)),
          ),
        ),
      ),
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

const requireActive = (installed: Installed, expected: string | undefined) =>
  expected === undefined || installed.manifest.active === expected
    ? Effect.void
    : Effect.fail(
        notInstalled(
          installed.facts,
          `The active release is not ${expected}, so there is nothing to roll back from.`,
        ),
      );

type RollbackInput = {
  /** Refuses to roll back unless this release is the active one. */
  readonly expectActive?: string;
  readonly profile: string;
  readonly root: RootSpec;
};

/**
 * Points the service back at the previous release, for a caller that holds
 * the install lock under `nonce`.
 */
export const rollbackHeld = (
  input: RollbackInput,
  nonce: string,
): Effect.Effect<RollbackReport, RemoteInstallError, RemoteCommand> =>
  Effect.gen(function* () {
    const installed = yield* probeInstalled(input);
    yield* requireActive(installed, input.expectActive);
    const target = planRollback(installed.facts);
    if (target._tag === "Blocked") {
      return yield* Effect.fail(notInstalled(installed.facts, target.message));
    }
    const [ready, readyMs] = yield* activateTarget(installed, target, nonce);
    return {
      from: target.manifest.previous ?? "",
      ready,
      readyMs,
      to: target.manifest.active ?? "",
    };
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
const locationOf = ({ facts, manifest }: Installed) => ({
  runtime: manifest.releases.find(({ id }) => id === manifest.active)?.runtime,
  service: serviceLocation({
    home: facts.home,
    profile: manifest.profile,
    root: facts.root,
  }),
});

/** What the restore and the database check run on. */
const restoreTargetFor = (installed: Installed): RestoreTarget => {
  const { runtime, service } = locationOf(installed);
  return {
    root: installed.facts.root,
    runtimeDirectory: `${installed.facts.root}/runtime/${runtime ?? ""}`,
    service,
  };
};

/** Without a previous release the rollback itself says so. */
const requirePreviousOpens = (installed: Installed, nonce: string) => {
  const { previous } = installed.manifest;
  return previous === undefined
    ? Effect.void
    : requireDatabaseOpens(restoreTargetFor(installed), nonce, previous);
};

/**
 * Points the service back at the previous release (its files stay installed
 * and activation re-verifies them) and waits for that Node to be ready. It
 * never restores a database backup, so before it changes anything it refuses
 * when the previous release cannot open the database.
 */
export const rollbackRemoteNode = (
  input: RollbackInput,
): Effect.Effect<RollbackReport, RemoteInstallError, RemoteCommand> =>
  probeInstalled(input).pipe(
    Effect.flatMap((installed) =>
      withInstallLock(lockOf(installed), (nonce) =>
        requireActive(installed, input.expectActive).pipe(
          Effect.andThen(requirePreviousOpens(installed, nonce)),
          Effect.andThen(rollbackHeld(input, nonce)),
        ),
      ),
    ),
  );

type CrashInput = {
  readonly profile: string;
  readonly root: RootSpec;
};

/**
 * The crashes the unit's supervisor recorded since the last switch of
 * release, as epoch seconds on the host. A Node installed before the unit
 * recorded crashes has none.
 */
export const readCrashes = (
  input: CrashInput,
): Effect.Effect<readonly number[], RemoteInstallError, RemoteCommand> =>
  probeInstalled(input).pipe(
    Effect.flatMap((installed) =>
      runStep(
        "Crash ledger",
        renderCrashLedgerScript(locationOf(installed).service.workingDirectory),
      ),
    ),
    Effect.map(({ stdout }) =>
      stdout
        .split("\n")
        .filter((line) => line.startsWith("crash="))
        .map((line) => Number(line.slice("crash=".length))),
    ),
  );

export type CrashRollback = {
  readonly from: string;
  /** What the database restore did, with the writes kept aside; absent when the update left the database alone. */
  readonly restore?: string;
  readonly to: string;
};

const restoreThenSwitch = (
  input: CrashInput,
  installed: Installed,
  nonce: string,
) => {
  const releases = {
    from: installed.manifest.active ?? "",
    to: installed.manifest.previous ?? "",
  };
  return restoreBeforeRollback(restoreTargetFor(installed), nonce, true).pipe(
    Effect.flatMap((restore) =>
      rollbackHeld({ ...input, expectActive: releases.from }, nonce).pipe(
        Effect.mapError((failure) => afterRestore(restore, failure, releases)),
        Effect.map(({ from, to }): CrashRollback => ({
          from,
          to,
          ...(restore === undefined ? {} : { restore }),
        })),
      ),
    ),
  );
};

/**
 * Returns a Node that crashed after its update to the previous release. Under
 * the install lock it restores the database backup the update made, keeping
 * the database the new release wrote (and naming what it wrote after the
 * backup), then switches the release back. A restore that cannot show the
 * database matches the previous release fails before the release changes.
 */
export const rollbackAfterCrashes = (
  input: CrashInput,
): Effect.Effect<CrashRollback, RemoteInstallError, RemoteCommand> =>
  probeInstalled(input).pipe(
    Effect.flatMap((installed) =>
      withInstallLock(lockOf(installed), (nonce) =>
        restoreThenSwitch(input, installed, nonce),
      ),
    ),
  );

const otherItems = (count: number): readonly string[] => {
  if (count === 0) return [];
  return [count === 1 ? "1 other item" : `${String(count)} other items`];
};

/** The count the script printed, or none when the host printed anything else. */
const countOf = (text: string | undefined): number =>
  text !== undefined && /^\d{1,6}$/u.test(text) ? Number(text) : 0;

/**
 * The removals the plan named, and what stays in the root: Maia's own entries
 * by name, every other entry as one count, because the host chose those names.
 */
export const uninstallReport = (
  stdout: string,
  planned: ReadonlySet<string>,
): UninstallReport => {
  const values = keyValues(stdout);
  const kept = (values.get("remaining") ?? "")
    .split(" ")
    .filter((entry) => MAIA_ROOT_ENTRIES.includes(entry));
  return {
    remaining: [...kept, ...otherItems(countOf(values.get("other")))],
    removed: listedValues(stdout, "removed", planned),
  };
};

/** What the uninstall script may print as `removed=`: the unit, the profile, the root and the listed releases. */
const plannedRemovals = (
  facts: HostFacts,
  manifest: InstallManifest,
  location: ReturnType<typeof serviceLocation>,
): ReadonlySet<string> =>
  new Set([
    location.unitPath,
    location.helperUnitPath,
    location.workingDirectory,
    facts.root,
    ...manifest.releases.map((release) => `versions/${release.id}`),
    ...manifest.releases.map((release) => `runtime/${release.runtime}`),
  ]);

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
    return uninstallReport(
      result.stdout,
      plannedRemovals(facts, manifest, location),
    );
  });
