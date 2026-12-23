import type {
  Blocker,
  InstallManifest,
  PinnedExecutor,
} from "../assessment/index.js";

import type { PLAN_SCHEMA } from "./layout.js";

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
