import {
  type Blocker,
  type HostFacts,
  type InstallManifest,
  MAIA_VERSION_PATTERN,
  MAX_MANIFEST_RELEASES,
  PROFILE_PATTERN,
} from "../assessment/index.js";

import {
  DISK_HEADROOM_BYTES,
  MAX_KEEP_RELEASES,
  MIN_KEEP_RELEASES,
} from "./layout.js";
import type { InstallPlan, InstallRequest, ReleaseArtifacts } from "./model.js";

export const PLAN_CHECKS = [
  "Under the install lock, install.json is still the one the probe read (compare-and-set).",
  "The host checks each uploaded file's SHA-256 before moving it into place.",
  "Activation re-checks every release and runtime file against its SHA256SUMS.",
  "The pinned runtime runs the bundle (maia-node --json version) and reports the release version.",
  "The release's bin/maia runs its CLI on the pinned runtime (maia --json version) and reports the same version.",
  "Maia never overwrites a unit file without its header or a root without its manifest.",
  "The unit is active and its MainPID is the Node that answers node.status through the SSH bridge.",
  "node.status reports lifecycle ready and hard containment.",
] as const;

const describeBytes = (bytes: number | undefined): string =>
  bytes === undefined
    ? "an unknown amount"
    : `${String(Math.floor(bytes / 1_048_576))} MiB`;

export const diskBlockers = (
  facts: HostFacts,
  uploadBytes: number,
): readonly Blocker[] => {
  const required = uploadBytes + DISK_HEADROOM_BYTES;
  return (facts.diskAvailableBytes ?? 0) < required
    ? [
        {
          code: "disk_space_low",
          message: `The install needs ${String(Math.ceil(required / 1_048_576))} MiB free under ${facts.root}; the host reports ${describeBytes(facts.diskAvailableBytes)}.`,
        },
      ]
    : [];
};

export const planMode = (
  current: InstallManifest | undefined,
  releaseId: string,
): InstallPlan["mode"] => {
  if (current?.active === undefined) return "install";
  return current.active === releaseId ? "reinstall" : "upgrade";
};

export const requestBlockers = (
  request: InstallRequest,
  artifacts: ReleaseArtifacts,
): readonly Blocker[] =>
  PROFILE_PATTERN.test(request.profile) &&
  Number.isInteger(request.keepReleases) &&
  request.keepReleases >= MIN_KEEP_RELEASES &&
  request.keepReleases <= MAX_KEEP_RELEASES &&
  MAIA_VERSION_PATTERN.test(artifacts.maiaVersion)
    ? []
    : [
        {
          code: "request_invalid",
          message: `The profile, release version or --keep value is invalid (keep ${String(MIN_KEEP_RELEASES)}-${String(MAX_KEEP_RELEASES)} releases).`,
        },
      ];

/** The manifest holds at most 16 releases; a plan past that stops before any write. */
export const releaseCountBlockers = (plan: InstallPlan): readonly Blocker[] =>
  plan.stagedManifest.releases.length > MAX_MANIFEST_RELEASES
    ? [
        {
          code: "too_many_releases",
          message: `${plan.root}/install.json would list ${String(plan.stagedManifest.releases.length)} releases on disk, more than ${String(MAX_MANIFEST_RELEASES)}.`,
          remedy:
            "Uninstall (it keeps the profile's state), then install again.",
        },
      ]
    : [];
