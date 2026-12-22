import { Effect } from "effect";

import type { RemoteCommand } from "../../command/index.js";
import {
  type HostFacts,
  type InstallManifest,
  keyValues,
  MAIA_ROOT_ENTRIES,
  renderUninstallScript,
  type RootSpec,
  serviceLocation,
} from "../../host/index.js";
import {
  listedValues,
  type RemoteInstallError,
  runStep,
  withInstallLock,
} from "../step/index.js";

import { lockOf, probeInstalled } from "./installed.js";

export type UninstallReport = {
  readonly remaining: readonly string[];
  readonly removed: readonly string[];
};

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
