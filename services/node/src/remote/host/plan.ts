import { createHash } from "node:crypto";

import { assessHost, type Blocker, currentManifest } from "./assessment.js";
import type { HostFacts } from "./facts.js";
import {
  type InstalledRelease,
  type InstallManifest,
  MANIFEST_SCHEMA,
} from "./manifest.js";
import { PROFILE_PATTERN, RELEASE_ID_PATTERN } from "./quote.js";

export const PLAN_SCHEMA = "maia.remote-install-plan/v1";
export const DEFAULT_KEEP_RELEASES = 3;
export const MAX_KEEP_RELEASES = 8;
export const MIN_KEEP_RELEASES = 2;

const DISK_HEADROOM_BYTES = 256 * 1024 * 1024;

export const BUNDLE_FILE = "maia-node.mjs";
export const HELPER_FILE = "maia-process-host-linux-x64";
export const RUNTIME_FILE = "node";
export const CHECKSUM_FILE = "SHA256SUMS";
/** Where the bundle resolves `@maiaos/agent/managed-worker` from. */
export const AGENT_DIRECTORY = "node_modules/@maiaos/agent";

export type ArtifactFile = {
  readonly bytes: number;
  readonly path: string;
  readonly sha256: string;
};

/** One file of the managed worker package, relative to its package root. */
export type PackageFile = {
  readonly bytes: number;
  readonly path: string;
  readonly sha256: string;
};

/**
 * The `@maiaos/agent` package (package.json, README.md and dist) whose
 * managed worker the Node verifies against its embedded identity at start.
 */
export type AgentPackage = {
  readonly bytes: number;
  readonly files: readonly PackageFile[];
  readonly root: string;
  /** SHA-256 over the sorted `<sha256>  <path>` lines. */
  readonly sha256: string;
};

/** The pinned runtime a plan installs, read and hashed on this machine. */
export type ReleaseArtifacts = {
  readonly agent: AgentPackage;
  readonly bundle: ArtifactFile;
  readonly helper: ArtifactFile;
  readonly maiaVersion: string;
  readonly runtime: ArtifactFile;
};

export type InstallRequest = {
  readonly host: string;
  readonly keepReleases: number;
  readonly profile: string;
};

export type PlannedFile = {
  readonly bytes: number;
  readonly mode: "0600" | "0700";
  readonly name: string;
  readonly sha256: string;
  readonly source: string;
};

export type ServiceDefinition = {
  readonly environment: readonly (readonly [string, string])[];
  readonly execStart: readonly string[];
  readonly launcherPath: string;
  readonly unitName: string;
  readonly unitPath: string;
  readonly workingDirectory: string;
};

export type InstallPlan = {
  readonly checks: readonly string[];
  readonly host: string;
  readonly manifest: InstallManifest;
  readonly mode: "install" | "reinstall" | "upgrade";
  readonly profile: string;
  readonly prune: {
    readonly releases: readonly string[];
    readonly runtimes: readonly string[];
  };
  readonly release: {
    readonly agent: AgentPackage;
    readonly directory: string;
    readonly files: readonly PlannedFile[];
    readonly id: string;
    readonly maiaVersion: string;
    readonly upload: boolean;
  };
  readonly root: string;
  readonly runtime: {
    readonly directory: string;
    readonly file: PlannedFile;
    readonly id: string;
    readonly upload: boolean;
  };
  readonly schema: typeof PLAN_SCHEMA;
  readonly service: ServiceDefinition;
  readonly uploadBytes: number;
};

export type PlanOutcome =
  | { readonly _tag: "Blocked"; readonly blockers: readonly Blocker[] }
  | { readonly _tag: "Ready"; readonly plan: InstallPlan };

export const unitNameFor = (profile: string): string =>
  `maia-node-${profile}.service`;

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** The `<sha256>  <path>` lines `sha256sum -c` reads, sorted by path. */
export const checksumLines = (
  files: readonly { readonly path: string; readonly sha256: string }[],
): string =>
  files
    .toSorted((left, right) => (left.path < right.path ? -1 : 1))
    .map((file) => `${file.sha256}  ${file.path}\n`)
    .join("");

export const packageDigest = (files: readonly PackageFile[]): string =>
  sha256(checksumLines(files));

/** Content-addressed: the same artifacts always get the same release. */
export const releaseIdFor = (artifacts: ReleaseArtifacts): string =>
  `${artifacts.maiaVersion}-${sha256(
    [
      artifacts.bundle.sha256,
      artifacts.helper.sha256,
      artifacts.agent.sha256,
      artifacts.runtime.sha256,
    ].join("\n"),
  ).slice(0, 12)}`;

export const runtimeIdFor = (runtime: ArtifactFile): string =>
  `node-${runtime.sha256.slice(0, 12)}`;

/** Where a profile's unit, launcher and state live, whatever release runs. */
export type ServiceLocation = Pick<
  ServiceDefinition,
  "launcherPath" | "unitName" | "unitPath" | "workingDirectory"
>;

export const serviceLocation = (input: {
  readonly home: string;
  readonly profile: string;
  readonly root: string;
}): ServiceLocation => {
  const unitName = unitNameFor(input.profile);
  const profileDirectory = `${input.root}/profiles/${input.profile}`;
  return {
    launcherPath: `${profileDirectory}/bridge`,
    unitName,
    unitPath: `${input.home}/.config/systemd/user/${unitName}`,
    workingDirectory: profileDirectory,
  };
};

/** The unit and launcher for one installed release; rollback reuses it. */
export const serviceDefinition = (input: {
  readonly home: string;
  readonly profile: string;
  readonly releaseId: string;
  readonly root: string;
  readonly runtimeId: string;
}): ServiceDefinition => {
  const location = serviceLocation(input);
  const runtimeBin = `${input.root}/runtime/${input.runtimeId}/bin`;
  return {
    ...location,
    environment: [
      ["MAIA_HOME", input.root],
      ["PATH", `${runtimeBin}:/usr/local/bin:/usr/bin:/bin`],
      ["XDG_RUNTIME_DIR", `${input.root}/run`],
      ["XDG_STATE_HOME", `${location.workingDirectory}/state`],
    ],
    execStart: [
      `${runtimeBin}/${RUNTIME_FILE}`,
      `${input.root}/versions/${input.releaseId}/${BUNDLE_FILE}`,
      "--desktop",
      "--profile",
      input.profile,
    ],
  };
};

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

const nextManifest = (input: {
  readonly current?: InstallManifest;
  readonly facts: HostFacts;
  readonly installed: InstalledRelease;
  readonly keep: number;
  readonly profile: string;
}): InstallManifest => {
  const previous = previousFor(input.current, input.installed.id);
  const releases = retained({
    keep: input.keep,
    pinned: new Set([input.installed.id, previous ?? input.installed.id]),
    releases: [
      ...(input.current?.releases ?? []).filter(
        (release) => release.id !== input.installed.id,
      ),
      input.installed,
    ],
  });
  return {
    active: input.installed.id,
    createdRoot:
      input.current?.createdRoot ?? input.facts.rootState === "absent",
    ...(previous === undefined ? {} : { previous }),
    profile: input.profile,
    releases,
    schema: MANIFEST_SCHEMA,
    unit: unitNameFor(input.profile),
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

const PLAN_CHECKS = [
  "The host checks each uploaded file's SHA-256 before moving it into place.",
  "Activation re-checks every release and runtime file against its SHA256SUMS.",
  "The pinned runtime runs the bundle (maia-node --json version) and reports the release version.",
  "Maia never overwrites a unit file without its header or a root without its manifest.",
  "The unit is active and its MainPID is the Node that answers node.status through the SSH bridge.",
  "node.status reports lifecycle ready and hard containment.",
] as const;

const plannedFiles = (artifacts: ReleaseArtifacts): readonly PlannedFile[] => [
  {
    bytes: artifacts.bundle.bytes,
    mode: "0600",
    name: BUNDLE_FILE,
    sha256: artifacts.bundle.sha256,
    source: artifacts.bundle.path,
  },
  {
    bytes: artifacts.helper.bytes,
    mode: "0700",
    name: HELPER_FILE,
    sha256: artifacts.helper.sha256,
    source: artifacts.helper.path,
  },
];

const describeBytes = (bytes: number | undefined): string =>
  bytes === undefined
    ? "an unknown amount"
    : `${String(Math.floor(bytes / 1_048_576))} MiB`;

const diskBlockers = (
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

const planMode = (
  current: InstallManifest | undefined,
  releaseId: string,
): InstallPlan["mode"] => {
  if (current?.active === undefined) return "install";
  return current.active === releaseId ? "reinstall" : "upgrade";
};

const requestBlockers = (
  request: InstallRequest,
  artifacts: ReleaseArtifacts,
): readonly Blocker[] =>
  PROFILE_PATTERN.test(request.profile) &&
  Number.isInteger(request.keepReleases) &&
  request.keepReleases >= MIN_KEEP_RELEASES &&
  request.keepReleases <= MAX_KEEP_RELEASES &&
  RELEASE_ID_PATTERN.test(`${artifacts.maiaVersion}-0`)
    ? []
    : [
        {
          code: "request_invalid",
          message: `The profile, release version or --keep value is invalid (keep ${String(MIN_KEEP_RELEASES)}-${String(MAX_KEEP_RELEASES)} releases).`,
        },
      ];

type Identity = {
  readonly releaseId: string;
  readonly runtimeId: string;
  readonly uploadRelease: boolean;
  readonly uploadRuntime: boolean;
};

const identify = (facts: HostFacts, artifacts: ReleaseArtifacts): Identity => {
  const releaseId = releaseIdFor(artifacts);
  const runtimeId = runtimeIdFor(artifacts.runtime);
  return {
    releaseId,
    runtimeId,
    uploadRelease: !facts.versions.includes(releaseId),
    uploadRuntime: !facts.runtimes.includes(runtimeId),
  };
};

const uploadSize = (identity: Identity, artifacts: ReleaseArtifacts): number =>
  (identity.uploadRelease
    ? plannedFiles(artifacts).reduce(
        (sum, file) => sum + file.bytes,
        artifacts.agent.bytes,
      )
    : 0) + (identity.uploadRuntime ? artifacts.runtime.bytes : 0);

const runtimePlan = (
  facts: HostFacts,
  identity: Identity,
  runtime: ArtifactFile,
): InstallPlan["runtime"] => ({
  directory: `${facts.root}/runtime/${identity.runtimeId}`,
  file: {
    bytes: runtime.bytes,
    mode: "0700",
    name: RUNTIME_FILE,
    sha256: runtime.sha256,
    source: runtime.path,
  },
  id: identity.runtimeId,
  upload: identity.uploadRuntime,
});

const releasePlan = (
  facts: HostFacts,
  identity: Identity,
  artifacts: ReleaseArtifacts,
): InstallPlan["release"] => ({
  agent: artifacts.agent,
  directory: `${facts.root}/versions/${identity.releaseId}`,
  files: plannedFiles(artifacts),
  id: identity.releaseId,
  maiaVersion: artifacts.maiaVersion,
  upload: identity.uploadRelease,
});

const serviceFor = (
  facts: HostFacts,
  identity: Identity,
  profile: string,
): ServiceDefinition =>
  serviceDefinition({
    home: facts.home,
    profile,
    releaseId: identity.releaseId,
    root: facts.root,
    runtimeId: identity.runtimeId,
  });

const buildPlan = (input: {
  readonly artifacts: ReleaseArtifacts;
  readonly facts: HostFacts;
  readonly identity: Identity;
  readonly request: InstallRequest;
}): InstallPlan => {
  const { artifacts, facts, identity, request } = input;
  const current = currentManifest(facts);
  const manifest = nextManifest({
    ...(current === undefined ? {} : { current }),
    facts,
    installed: { id: identity.releaseId, runtime: identity.runtimeId },
    keep: request.keepReleases,
    profile: request.profile,
  });
  return {
    checks: PLAN_CHECKS,
    host: request.host,
    manifest,
    mode: planMode(current, identity.releaseId),
    profile: request.profile,
    prune: pruneBetween(current, manifest),
    release: releasePlan(facts, identity, artifacts),
    root: facts.root,
    runtime: runtimePlan(facts, identity, artifacts.runtime),
    schema: PLAN_SCHEMA,
    service: serviceFor(facts, identity, request.profile),
    uploadBytes: uploadSize(identity, artifacts),
  };
};

/**
 * A deterministic plan: the same facts, request and artifacts always yield
 * the same plan. A host that cannot hold hard containment gets every blocker
 * at once, and Maia uploads or changes nothing for it.
 */
export const planInstall = (input: {
  readonly artifacts: ReleaseArtifacts;
  readonly facts: HostFacts;
  readonly request: InstallRequest;
}): PlanOutcome => {
  const identity = identify(input.facts, input.artifacts);
  const blockers = [
    ...requestBlockers(input.request, input.artifacts),
    ...assessHost(input.facts, input.request.profile),
    ...diskBlockers(input.facts, uploadSize(identity, input.artifacts)),
  ];
  return blockers.length > 0
    ? { _tag: "Blocked", blockers }
    : { _tag: "Ready", plan: buildPlan({ ...input, identity }) };
};

export type RollbackOutcome =
  | { readonly _tag: "Blocked"; readonly message: string }
  | {
      readonly _tag: "Ready";
      readonly manifest: InstallManifest;
      readonly service: ServiceDefinition;
    };

/** The rollback target: the previous release, with the same service shape. */
export const planRollback = (facts: HostFacts): RollbackOutcome => {
  const current = currentManifest(facts);
  const target = current?.releases.find(
    (release) => release.id === current.previous,
  );
  if (
    current?.active === undefined ||
    target === undefined ||
    !facts.versions.includes(target.id) ||
    !facts.runtimes.includes(target.runtime)
  ) {
    return {
      _tag: "Blocked",
      message: "No installed previous release remains to roll back to.",
    };
  }
  return {
    _tag: "Ready",
    manifest: { ...current, active: target.id, previous: current.active },
    service: serviceDefinition({
      home: facts.home,
      profile: current.profile,
      releaseId: target.id,
      root: facts.root,
      runtimeId: target.runtime,
    }),
  };
};
