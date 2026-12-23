import {
  type HostFacts,
  type InstalledRelease,
  type InstallManifest,
  MANIFEST_SCHEMA,
  unitNameFor,
} from "../assessment/index.js";

import type { InstallLock, InstallPlan, InstallRequest } from "./model.js";
import type { Identity } from "./release-id.js";

/** Drops the oldest unpinned releases until at most `keep` remain. */
const retained = (input: {
  readonly keep: number;
  readonly pinned: ReadonlySet<string>;
  readonly releases: readonly InstalledRelease[];
}): readonly InstalledRelease[] => {
  const excess = Math.max(0, input.releases.length - input.keep);
  const dropped = new Set(
    input.releases
      .filter((release) => !input.pinned.has(release.id))
      .slice(0, excess)
      .map((release) => release.id),
  );
  return input.releases.filter((release) => !dropped.has(release.id));
};

const previousFor = (
  current: InstallManifest | undefined,
  releaseId: string,
): string | undefined =>
  current?.active === releaseId ? current.previous : current?.active;

/** A first install's manifest: no release yet, the root's ownership recorded. */
const seedManifest = (facts: HostFacts, profile: string): InstallManifest => ({
  createdRoot: facts.rootState === "absent",
  profile,
  releases: [],
  schema: MANIFEST_SCHEMA,
  unit: unitNameFor(profile),
});

/**
 * The listed releases worth keeping listed: each one whose directory the
 * probe found, and one the probe did not find (a failed install) while it
 * alone names a runtime directory the probe found, so that runtime stays
 * listed until pruning removes it. Pruning drops the rest, so failed
 * installs do not pile up in the manifest.
 */
const listedOnDisk = (
  releases: readonly InstalledRelease[],
  facts: HostFacts,
  installed: InstalledRelease,
): readonly InstalledRelease[] => {
  const present = releases.filter((release) =>
    facts.versions.includes(release.id),
  );
  const listedRuntimes = new Set([
    installed.runtime,
    ...present.map((release) => release.runtime),
  ]);
  return releases.filter(
    (release, index) =>
      present.includes(release) ||
      (facts.runtimes.includes(release.runtime) &&
        !listedRuntimes.has(release.runtime) &&
        releases.findIndex((other) => other.runtime === release.runtime) ===
          index),
  );
};

/** `base` with `installed` recorded last; which release runs stays the same. */
const stagedFrom = (
  base: InstallManifest,
  installed: InstalledRelease,
  facts: HostFacts,
): InstallManifest => ({
  ...base,
  releases: [
    ...listedOnDisk(base.releases, facts, installed).filter(
      (release) => release.id !== installed.id,
    ),
    installed,
  ],
});

const nextManifest = (input: {
  readonly current?: InstallManifest;
  readonly installed: InstalledRelease;
  readonly keep: number;
  readonly staged: InstallManifest;
}): InstallManifest => {
  const previous = previousFor(input.current, input.installed.id);
  return {
    ...input.staged,
    active: input.installed.id,
    ...(previous === undefined ? {} : { previous }),
    releases: retained({
      keep: input.keep,
      pinned: new Set([input.installed.id, previous ?? input.installed.id]),
      releases: input.staged.releases,
    }),
  };
};

/** What leaves the host when `next` replaces `current`: Maia-listed entries alone. */
export const pruneBetween = (
  current: InstallManifest | undefined,
  next: InstallManifest,
): InstallPlan["prune"] => {
  const keptReleases = new Set(next.releases.map((release) => release.id));
  const keptRuntimes = new Set(next.releases.map((release) => release.runtime));
  const before = current?.releases ?? [];
  return {
    releases: before
      .map((release) => release.id)
      .filter((id) => !keptReleases.has(id)),
    runtimes: [...new Set(before.map((release) => release.runtime))].filter(
      (id) => !keptRuntimes.has(id),
    ),
  };
};

export const lockFor = (
  facts: HostFacts,
  current: InstallManifest | undefined,
  profile: string,
): InstallLock =>
  current === undefined || facts.manifest === undefined
    ? { seed: seedManifest(facts, profile) }
    : { probedManifest: facts.manifest };

/** The staged manifest and the final one that replaces `current`. */
export const manifestsFor = (input: {
  readonly current?: InstallManifest;
  readonly facts: HostFacts;
  readonly identity: Identity;
  readonly request: InstallRequest;
}) => {
  const installed = {
    id: input.identity.releaseId,
    runtime: input.identity.runtimeId,
  };
  const staged = stagedFrom(
    input.current ?? seedManifest(input.facts, input.request.profile),
    installed,
    input.facts,
  );
  const manifest = nextManifest({
    ...(input.current === undefined ? {} : { current: input.current }),
    installed,
    keep: input.request.keepReleases,
    staged,
  });
  return {
    active: { ...manifest, releases: staged.releases },
    manifest,
    staged,
  };
};
