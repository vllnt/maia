import { createHash } from "node:crypto";

import { NODE_BUNDLE_FILES } from "../../bundle/index.js";

import {
  assessHost,
  assessSessionSocketRoom,
  type Blocker,
  currentManifest,
} from "./assessment.js";
import {
  pinnedDirectoriesFromPath,
  type PinnedExecutor,
  planExecutors,
  SYSTEM_PATH,
} from "./executors.js";
import type { HostFacts } from "./facts.js";
import {
  type InstalledRelease,
  type InstallManifest,
  MANIFEST_SCHEMA,
  MAX_MANIFEST_RELEASES,
} from "./manifest.js";
import {
  helperUnitNameFor,
  MAIA_VERSION_PATTERN,
  PROFILE_PATTERN,
  unitNameFor,
} from "./quote.js";

export const PLAN_SCHEMA = "maia.remote-install-plan/v1";
/** Where an install lives and the profile it serves when the caller names neither. */
export const DEFAULT_INSTALL_ROOT = "~/.maia";
export const DEFAULT_INSTALL_PROFILE = "default";
export const DEFAULT_KEEP_RELEASES = 3;
export const MAX_KEEP_RELEASES = 8;
export const MIN_KEEP_RELEASES = 2;

const DISK_HEADROOM_BYTES = 256 * 1024 * 1024;

/** The file the unit runs; it loads `MAIN_FILE` beside it (see `NODE_BUNDLE_FILES`). */
export const BUNDLE_FILE = NODE_BUNDLE_FILES.launcher;
export const MAIN_FILE = NODE_BUNDLE_FILES.main;
/** The `@maiaos/cli` bundle in the release, run by the `bin/maia` launcher. */
export const CLI_FILE = "maia.mjs";
/** The launcher worker MCP finds on the unit's PATH: the release's `bin/` holds it alone. */
export const CLI_LAUNCHER = "bin/maia";
/** The link the unit and the bridge run through; one rename moves it to another release. */
export const CURRENT_LINK = "current";
/** The release's own entry script: its environment and runtime, then the bundle. */
export const LAUNCH_FILE = "launch";
export const HELPER_FILE = "maia-process-host-linux-x64";
export const RUNTIME_FILE = "node";
export const CHECKSUM_FILE = "SHA256SUMS";
/** Where the bundle resolves `@maiaos/agent/managed-worker` from. */
export const AGENT_DIRECTORY = "node_modules/@maiaos/agent";
/** Where the bundle finds the local panel's build: `panel/` beside it. */
export const PANEL_DIRECTORY = "panel";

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

/** A folder of files, listed relative to `root`, that travels in one archive. */
export type FileTree = {
  readonly bytes: number;
  readonly files: readonly PackageFile[];
  readonly root: string;
};

/**
 * The `@maiaos/agent` package (package.json, README.md and dist) whose
 * managed worker the Node verifies against its embedded identity at start.
 */
export type AgentPackage = FileTree & {
  /** SHA-256 over the sorted `<sha256>  <path>` lines. */
  readonly sha256: string;
};

/** The pinned runtime a plan installs, read and hashed on this machine. */
export type ReleaseArtifacts = {
  readonly agent: AgentPackage;
  readonly bundle: ArtifactFile;
  /** The CLI bundle worker MCP launches as `maia mcp --worker`. */
  readonly cli: ArtifactFile;
  readonly helper: ArtifactFile;
  readonly maiaVersion: string;
  /** The bundle the launcher imports. */
  readonly main: ArtifactFile;
  /** The local panel's build (`index.html`, `assets/`), absent from a release that ships none. */
  readonly panel?: FileTree;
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
  /** The fixed entry point: the unit and the bridge run it through the `current` link. */
  readonly entryPath: string;
  readonly environment: readonly (readonly [string, string])[];
  readonly execStart: readonly string[];
  /** The unit beside the Node's whose control group holds the helpers: a Node restart leaves it alone. */
  readonly helperUnitName: string;
  readonly helperUnitPath: string;
  readonly launcherPath: string;
  readonly unitName: string;
  readonly unitPath: string;
  readonly workingDirectory: string;
};

/**
 * What the lock step checks under the lock: `install.json` must still be the
 * one the probe read, or, on a first install, absent; then the seed is
 * written so a failed first install stays resumable and removable.
 */
export type InstallLock = {
  readonly probedManifest?: string;
  readonly seed?: InstallManifest;
};

/**
 * The release that runs before this plan activates its own, with the service
 * that names it. An install under the older layout needs it to reach the
 * `current` link before the plan's release does.
 */
export type RunningRelease = {
  readonly id: string;
  readonly service: ServiceDefinition;
};

export type InstallPlan = {
  /** The manifest while the new release runs, before pruning drops any. */
  readonly activeManifest: InstallManifest;
  readonly checks: readonly string[];
  /** The vendor executors the unit's PATH pins, and the ones it lacks. */
  readonly executors: readonly PinnedExecutor[];
  readonly host: string;
  readonly lock: InstallLock;
  /** The final manifest, after pruning. */
  readonly manifest: InstallManifest;
  readonly mode: "install" | "reinstall" | "upgrade";
  readonly profile: string;
  readonly prune: {
    readonly releases: readonly string[];
    readonly runtimes: readonly string[];
  };
  readonly release: {
    readonly agent: AgentPackage;
    /** The `bin/maia` launcher first on the unit's PATH, and the CLI bundle's digest. */
    readonly cli: { readonly path: string; readonly sha256: string };
    readonly directory: string;
    readonly files: readonly PlannedFile[];
    readonly id: string;
    readonly maiaVersion: string;
    /** The local panel's files, uploaded with the release and placed in `panel/`. */
    readonly panel?: FileTree;
    readonly upload: boolean;
  };
  readonly root: string;
  /** The release the older layout runs, when the plan replaces it and no `current` link exists yet. */
  readonly running?: RunningRelease;
  readonly runtime: {
    readonly directory: string;
    readonly file: PlannedFile;
    readonly id: string;
    readonly upload: boolean;
  };
  readonly schema: typeof PLAN_SCHEMA;
  readonly service: ServiceDefinition;
  /** The manifest once the new release is in place, before it runs. */
  readonly stagedManifest: InstallManifest;
  readonly uploadBytes: number;
};

export type PlanOutcome =
  | { readonly _tag: "Blocked"; readonly blockers: readonly Blocker[] }
  | { readonly _tag: "Ready"; readonly plan: InstallPlan };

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

/**
 * Content-addressed: the same artifacts always get the same release. The
 * panel joins the id when the release ships one, so a release without it
 * keeps the id it always had.
 */
export const releaseIdFor = (artifacts: ReleaseArtifacts): string =>
  `${artifacts.maiaVersion}-${sha256(
    [
      artifacts.bundle.sha256,
      artifacts.main.sha256,
      artifacts.helper.sha256,
      artifacts.agent.sha256,
      artifacts.runtime.sha256,
      artifacts.cli.sha256,
      ...(artifacts.panel === undefined
        ? []
        : [packageDigest(artifacts.panel.files)]),
    ].join("\n"),
  ).slice(0, 12)}`;

export const runtimeIdFor = (runtime: ArtifactFile): string =>
  `node-${runtime.sha256.slice(0, 12)}`;

/** The maia-node version a release id names (`<version>-<12 hex digits>`). */
export const releaseVersionOf = (releaseId: string): string =>
  releaseId.replace(/-[a-f0-9]{12}$/u, "");

/** Where a profile's unit, launcher and state live, whatever release runs. */
export type ServiceLocation = Pick<
  ServiceDefinition,
  | "entryPath"
  | "helperUnitName"
  | "helperUnitPath"
  | "launcherPath"
  | "unitName"
  | "unitPath"
  | "workingDirectory"
>;

export const serviceLocation = (input: {
  readonly home: string;
  readonly profile: string;
  readonly root: string;
}): ServiceLocation => {
  const unitName = unitNameFor(input.profile);
  const helperUnitName = helperUnitNameFor(input.profile);
  const profileDirectory = `${input.root}/profiles/${input.profile}`;
  return {
    entryPath: `${input.root}/${CURRENT_LINK}/${LAUNCH_FILE}`,
    helperUnitName,
    helperUnitPath: `${input.home}/.config/systemd/user/${helperUnitName}`,
    launcherPath: `${profileDirectory}/bridge`,
    unitName,
    unitPath: `${input.home}/.config/systemd/user/${unitName}`,
    workingDirectory: profileDirectory,
  };
};

export const runtimeBinFor = (root: string, runtimeId: string): string =>
  `${root}/runtime/${runtimeId}/bin`;

/** The release's own `bin/`: its `maia` launcher and nothing else. */
export const releaseBinFor = (root: string, releaseId: string): string =>
  `${root}/versions/${releaseId}/bin`;

/**
 * The release's `bin/` first, so worker MCP launches the CLI of the running
 * release, then the pinned executor directories, the release's runtime and
 * the system directories, never the user's login PATH.
 */
const unitPath = (input: {
  readonly pathDirectories?: readonly string[];
  readonly releaseId: string;
  readonly root: string;
  readonly runtimeId: string;
}): string =>
  [
    ...new Set([
      releaseBinFor(input.root, input.releaseId),
      ...(input.pathDirectories ?? []),
      runtimeBinFor(input.root, input.runtimeId),
      ...SYSTEM_PATH,
    ]),
  ].join(":");

/** The unit and launcher for one installed release; rollback reuses it. */
export const serviceDefinition = (input: {
  readonly home: string;
  readonly pathDirectories?: readonly string[];
  readonly profile: string;
  readonly releaseId: string;
  readonly root: string;
  readonly runtimeId: string;
}): ServiceDefinition => {
  const location = serviceLocation(input);
  const runtimeBin = runtimeBinFor(input.root, input.runtimeId);
  return {
    ...location,
    environment: [
      ["MAIA_HOME", input.root],
      ["PATH", unitPath(input)],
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

const PLAN_CHECKS = [
  "Under the install lock, install.json is still the one the probe read (compare-and-set).",
  "The host checks each uploaded file's SHA-256 before moving it into place.",
  "Activation re-checks every release and runtime file against its SHA256SUMS.",
  "The pinned runtime runs the bundle (maia-node --json version) and reports the release version.",
  "The release's bin/maia runs its CLI on the pinned runtime (maia --json version) and reports the same version.",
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
    bytes: artifacts.main.bytes,
    mode: "0600",
    name: MAIN_FILE,
    sha256: artifacts.main.sha256,
    source: artifacts.main.path,
  },
  {
    bytes: artifacts.helper.bytes,
    mode: "0700",
    name: HELPER_FILE,
    sha256: artifacts.helper.sha256,
    source: artifacts.helper.path,
  },
  {
    bytes: artifacts.cli.bytes,
    mode: "0600",
    name: CLI_FILE,
    sha256: artifacts.cli.sha256,
    source: artifacts.cli.path,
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
  MAIA_VERSION_PATTERN.test(artifacts.maiaVersion)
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
        artifacts.agent.bytes + (artifacts.panel?.bytes ?? 0),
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
  cli: {
    path: `${facts.root}/versions/${identity.releaseId}/${CLI_LAUNCHER}`,
    sha256: artifacts.cli.sha256,
  },
  directory: `${facts.root}/versions/${identity.releaseId}`,
  files: plannedFiles(artifacts),
  id: identity.releaseId,
  maiaVersion: artifacts.maiaVersion,
  ...(artifacts.panel === undefined ? {} : { panel: artifacts.panel }),
  upload: identity.uploadRelease,
});

const serviceFor = (input: {
  readonly facts: HostFacts;
  readonly identity: Identity;
  readonly pathDirectories: readonly string[];
  readonly profile: string;
}): ServiceDefinition =>
  serviceDefinition({
    home: input.facts.home,
    pathDirectories: input.pathDirectories,
    profile: input.profile,
    releaseId: input.identity.releaseId,
    root: input.facts.root,
    runtimeId: input.identity.runtimeId,
  });

/** The active release with the service that names it. */
const runningOf = (
  active: InstalledRelease,
  input: {
    readonly facts: HostFacts;
    readonly pathDirectories: readonly string[];
    readonly profile: string;
  },
): RunningRelease => ({
  id: active.id,
  service: serviceDefinition({
    home: input.facts.home,
    pathDirectories: input.pathDirectories,
    profile: input.profile,
    releaseId: active.id,
    root: input.facts.root,
    runtimeId: active.runtime,
  }),
});

/** The release a manifest names as active, when it lists it. */
const activeOf = (manifest: InstallManifest | undefined) =>
  manifest?.releases.find((release) => release.id === manifest.active);

const lockFor = (
  facts: HostFacts,
  current: InstallManifest | undefined,
  profile: string,
): InstallLock =>
  current === undefined || facts.manifest === undefined
    ? { seed: seedManifest(facts, profile) }
    : { probedManifest: facts.manifest };

/** The staged manifest and the final one that replaces `current`. */
const manifestsFor = (input: {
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

type PlanInput = {
  readonly artifacts: ReleaseArtifacts;
  readonly facts: HostFacts;
  readonly identity: Identity;
  readonly request: InstallRequest;
};

/** What the plan installs: the release, its runtime, the pinned executors and the unit. */
const installedParts = (input: PlanInput, current?: InstallManifest) => {
  const { artifacts, facts, identity, request } = input;
  const executors = planExecutors(facts.executors, {
    bin: runtimeBinFor(facts.root, identity.runtimeId),
    sha256: artifacts.runtime.sha256,
  });
  const active = activeOf(current);
  const running =
    active === undefined ||
    active.id === identity.releaseId ||
    facts.current !== undefined
      ? undefined
      : runningOf(active, {
          facts,
          pathDirectories: executors.pathDirectories,
          profile: request.profile,
        });
  return {
    executors: executors.executors,
    release: releasePlan(facts, identity, artifacts),
    runtime: runtimePlan(facts, identity, artifacts.runtime),
    ...(running === undefined ? {} : { running }),
    service: serviceFor({
      facts,
      identity,
      pathDirectories: executors.pathDirectories,
      profile: request.profile,
    }),
  };
};

const buildPlan = (input: PlanInput): InstallPlan => {
  const { artifacts, facts, identity, request } = input;
  const current = currentManifest(facts);
  const { active, manifest, staged } = manifestsFor({
    ...input,
    ...(current === undefined ? {} : { current }),
  });
  return {
    ...installedParts(input, current),
    activeManifest: active,
    checks: PLAN_CHECKS,
    host: request.host,
    lock: lockFor(facts, current, request.profile),
    manifest,
    mode: planMode(current, identity.releaseId),
    profile: request.profile,
    prune: pruneBetween(current, manifest),
    root: facts.root,
    schema: PLAN_SCHEMA,
    stagedManifest: staged,
    uploadBytes: uploadSize(identity, artifacts),
  };
};

/** The manifest holds at most 16 releases; a plan past that stops before any write. */
const releaseCountBlockers = (plan: InstallPlan): readonly Blocker[] =>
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
  const plan = buildPlan({ ...input, identity });
  const blockers = [
    ...requestBlockers(input.request, input.artifacts),
    ...assessHost(input.facts, input.request.profile),
    ...(plan.mode === "install" ? assessSessionSocketRoom(input.facts) : []),
    ...diskBlockers(input.facts, uploadSize(identity, input.artifacts)),
    ...releaseCountBlockers(plan),
  ];
  return blockers.length > 0
    ? { _tag: "Blocked", blockers }
    : { _tag: "Ready", plan };
};

export type RollbackOutcome =
  | { readonly _tag: "Blocked"; readonly message: string }
  | {
      readonly _tag: "Ready";
      readonly manifest: InstallManifest;
      readonly service: ServiceDefinition;
    };

/** The service of the active release, or undefined when no release is active. */
export const activeService = (
  facts: HostFacts,
): ServiceDefinition | undefined => {
  const current = currentManifest(facts);
  const active = activeOf(current);
  return current === undefined || active === undefined
    ? undefined
    : serviceDefinition({
        home: facts.home,
        pathDirectories: pinnedDirectoriesFromPath(facts.unit.path, facts.root),
        profile: current.profile,
        releaseId: active.id,
        root: facts.root,
        runtimeId: active.runtime,
      });
};

/** The installed manifest, its active release and the previous one, when all three remain on the host. */
const rollbackPair = (facts: HostFacts) => {
  const current = currentManifest(facts);
  const active = activeOf(current);
  const target = current?.releases.find(
    (release) => release.id === current.previous,
  );
  return current === undefined ||
    active === undefined ||
    target === undefined ||
    !facts.versions.includes(target.id) ||
    !facts.runtimes.includes(target.runtime)
    ? undefined
    : { active, current, target };
};

const NO_ROLLBACK_TARGET: RollbackOutcome = {
  _tag: "Blocked",
  message: "No installed previous release remains to roll back to.",
};

/** The rollback target: the previous release, with the same service shape. */
export const planRollback = (facts: HostFacts): RollbackOutcome => {
  const pair = rollbackPair(facts);
  if (pair === undefined) return NO_ROLLBACK_TARGET;
  const { active, current, target } = pair;
  const pathDirectories = pinnedDirectoriesFromPath(
    facts.unit.path,
    facts.root,
  );
  return {
    _tag: "Ready",
    manifest: { ...current, active: target.id, previous: active.id },
    service: serviceDefinition({
      home: facts.home,
      pathDirectories,
      profile: current.profile,
      releaseId: target.id,
      root: facts.root,
      runtimeId: target.runtime,
    }),
  };
};
