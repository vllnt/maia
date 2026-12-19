import { createHash } from "node:crypto";

import { bridgeScript } from "@maiaos/sdk/node/effect";
import { Effect, Random } from "effect";

import { MANAGED_HEADER } from "./facts.js";
import {
  type InstalledRelease,
  type InstallManifest,
  writeInstallManifest,
} from "./manifest.js";
import {
  AGENT_DIRECTORY,
  BUNDLE_FILE,
  CHECKSUM_FILE,
  checksumLines,
  CLI_FILE,
  CLI_LAUNCHER,
  CURRENT_LINK,
  DEFAULT_INSTALL_PROFILE,
  type FileTree,
  type InstallPlan,
  LAUNCH_FILE,
  PANEL_DIRECTORY,
  type PlannedFile,
  type RunningRelease,
  RUNTIME_FILE,
  type ServiceDefinition,
  type ServiceLocation,
} from "./plan.js";
import {
  isPlainAbsolutePath,
  PATH_SEGMENT_PATTERN,
  RELEASE_ID_PATTERN,
  RUNTIME_ID_PATTERN,
  shellQuote,
} from "./quote.js";
import {
  CRASH_LEDGER,
  renderCliLauncher,
  renderHelperUnit,
  renderLauncher,
  renderReleaseLaunch,
  renderUnit,
  UNSET_NODE_ENVIRONMENT,
} from "./unit.js";
import { WRITTEN_QUERY } from "./written-query.js";

/** Exit status of a remote script that refused to continue. */
export const REMOTE_REFUSAL_EXIT = 65;

/** Starts the standard-error line a Maia script writes to say why it refused. */
export const REMOTE_DIAGNOSTIC_PREFIX = "maia-remote: ";

/** The refusal of a restore whose undo did not finish; the report names the folder that keeps the rest. */
export const RESTORE_INCOMPLETE =
  "The database restore stopped part way and could not be undone completely.";

/** The refusal of a restore point whose database stayed locked; the update stops before the drain or activation. */
export const RESTORE_POINT_BUSY =
  "The database stayed locked, so no restore point was taken.";

/**
 * Why a Maia script refuses: a closed set. The script prints an ID, and Maia
 * words the report from this table, so no text from the host reaches a report
 * or the job record.
 */
const REFUSALS = {
  cliFailed: "The release's CLI launcher cannot run its CLI.",
  currentForeign:
    "The current entry in the install root is not the link Maia manages.",
  currentUnknown:
    "The current link names a release this install does not know; Maia changed nothing.",
  lockHeld:
    "Another install holds the install lock; remove it if no install is running.",
  lockNotHeld: "This install no longer holds the install lock.",
  manifestChanged:
    "install.json changed since the probe; run the command again.",
  profileConfigDraft:
    "The profile's config.toml.maia-new is not a draft Maia can remove; move it away, then run the command again; the release was not switched.",
  profileConfigFailed:
    "The new profile's config.toml could not be created; the release was not switched.",
  profileConfigNotFile:
    "The profile's config.toml is not a regular file, so its Node could not read it; the release was not switched.",
  profileStateUnreadable:
    "The profile's state folder could not be listed, so Maia cannot tell whether the profile is new; the release was not switched.",
  releaseCorrupt:
    "A file of the release is missing or does not match its SHA-256.",
  releaseMismatch: "The release holds different SHA256SUMS than the plan.",
  restoreCheckFailed:
    "The database backup failed its integrity check; the database was not changed.",
  restoreFailed: "The database backup could not be put in place.",
  restoreIncomplete: RESTORE_INCOMPLETE,
  restorePointBusy: RESTORE_POINT_BUSY,
  restorePointUnreadable:
    "The migration backups could not be listed, so no restore point was taken.",
  restoreVersionMismatch:
    "The database backup is at another schema version than the restore point; the database was not changed.",
  rootForeign: "The install root holds files a Maia install did not create.",
  runtimeFailed: "The pinned runtime cannot run the bundle.",
  symbolicLink:
    "A path Maia manages is a symbolic link; Maia never follows one.",
  systemdEnableFailed: "systemd could not enable the unit.",
  systemdReloadFailed: "systemd could not reload its units.",
  systemdRestartFailed: "systemd could not restart the unit.",
  systemdStartFailed: "systemd could not start the helper unit.",
  systemdStopFailed: "systemd could not stop the unit.",
  systemdUnavailable:
    "The systemd user manager does not answer; nothing was removed.",
  unitForeign: "The unit file has no Maia header.",
  unitNotStopped: "The unit is not stopped; stop it before uninstalling.",
  unitOtherRoot: "The unit file serves another Maia root.",
  uploadCorrupt: "An uploaded file does not match its SHA-256.",
  uploadMissing: "The release's staged upload is missing.",
} as const;

type RefusalId = keyof typeof REFUSALS;

const isRefusalId = (id: string): id is RefusalId =>
  Object.hasOwn(REFUSALS, id);

/** The shell word that makes a script refuse with `id`. */
const refuse = (id: RefusalId): string => `fail ${id}`;

/**
 * Maia's sentence for the refusal ID a script wrote. The script exits right
 * after it refuses, so its own is the last prefixed line. The login shell, a
 * proxy and every command it ran share standard error; text that is not a
 * known ID is theirs and never reaches a report.
 */
export const refusalReason = (
  exitCode: number,
  stderr: string,
): string | undefined => {
  if (exitCode !== REMOTE_REFUSAL_EXIT) return undefined;
  const id = stderr
    .split("\n")
    .findLast((line) => line.startsWith(REMOTE_DIAGNOSTIC_PREFIX))
    ?.slice(REMOTE_DIAGNOSTIC_PREFIX.length);
  return id !== undefined && isRefusalId(id) ? REFUSALS[id] : undefined;
};

const pair = (line: string): readonly [string, string] => {
  const separator = line.indexOf("=");
  return separator < 0
    ? ["", line]
    : [line.slice(0, separator), line.slice(separator + 1)];
};

/** The `key=value` lines a script prints, last value per key. */
export const keyValues = (stdout: string): ReadonlyMap<string, string> =>
  new Map(stdout.split("\n").map(pair));

/** Every script these steps run below `<root>` holds the caller's lock. */
export type LockedStep = {
  readonly nonce: string;
  readonly root: string;
};

const LOCK = ".install-lock";
const HEREDOC_DELIMITER = "MAIA_REMOTE_EOF";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const NONCE_PATTERN = /^[a-f0-9]{32}$/u;

type Kind = "runtime" | "versions";

const prologue = (root: string): readonly string[] => {
  if (!isPlainAbsolutePath(root)) {
    throw new TypeError("The install root is not a plain absolute path.");
  }
  return [
    "set -eu",
    "umask 077",
    "export LC_ALL=C",
    `root=${shellQuote(root)}`,
    `fail() { printf '${REMOTE_DIAGNOSTIC_PREFIX}%s\\n' "$1" >&2; exit ${String(REMOTE_REFUSAL_EXIT)}; }`,
    `no_link() { for path; do [ ! -L "$path" ] || ${refuse("symbolicLink")}; done; }`,
  ];
};

/**
 * `holds_lock` re-checks the nonce right before each write to the manifest
 * or to systemd, so a script that outlives its caller's lock stops there.
 */
const lockLines = (nonce: string): readonly string[] => {
  if (!NONCE_PATTERN.test(nonce)) throw new TypeError("Invalid lock nonce.");
  return [
    `lock="$root/${LOCK}"`,
    `nonce=${shellQuote(nonce)}`,
    `holds_lock() { [ "$(cat "$lock/owner" 2>/dev/null)" = "$nonce" ] || ${refuse("lockNotHeld")}; }`,
  ];
};

/** The prologue of a step that runs while this caller holds the lock, and refuses otherwise. */
const lockedPrologue = (step: LockedStep): readonly string[] => [
  ...prologue(step.root),
  ...lockLines(step.nonce),
  'no_link "$root" "$lock" "$lock/owner"',
  "holds_lock",
  'no_link "$root/versions" "$root/runtime" "$root/profiles" "$root/run"',
];

const RELEASE_LOCK =
  'if [ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$nonce" ]; then rm -f "$lock/owner"; rmdir "$lock" 2>/dev/null || true; fi';

/** A here-document whose body can neither cut it short nor expand. */
const hereDocument = (
  commandLine: string,
  content: string,
): readonly string[] => {
  if (content.split("\n").includes(HEREDOC_DELIMITER)) {
    throw new TypeError("The file content contains the here-document marker.");
  }
  return [
    commandLine.replace("<<", `<<'${HEREDOC_DELIMITER}'`),
    content.endsWith("\n") ? content.slice(0, -1) : content,
    HEREDOC_DELIMITER,
  ];
};

/** Writes a fresh file: a planted link at the path goes first, never followed. */
const writeFile = (path: string, content: string): readonly string[] => [
  `rm -f ${path}`,
  ...hereDocument(`cat > ${path} <<`, content),
];

const manifestLine = (manifest: InstallManifest): string =>
  `${writeInstallManifest(manifest)}\n`;

/** Replaces `install.json` in one rename. */
const writeManifest = (manifest: InstallManifest): readonly string[] => [
  "holds_lock",
  ...writeFile('"$root/install.json.maia-new"', manifestLine(manifest)),
  "sync",
  'mv -f "$root/install.json.maia-new" "$root/install.json"',
];

/**
 * Under the lock, `install.json` must still be what the probe read, so the
 * plan built from it holds (compare-and-set). A first install finds none and
 * writes `seed`, which keeps the root resumable and removable if a later
 * step fails.
 */
const expectManifest = (
  probed: string | undefined,
  seed: InstallManifest | undefined,
): readonly string[] => {
  const changed = refuse("manifestChanged");
  if (probed !== undefined) {
    return [
      'no_link "$root/install.json"',
      ...hereDocument(
        `cmp -s - "$root/install.json" << || ${changed}`,
        `${probed}\n`,
      ),
    ];
  }
  return [
    `if [ -e "$root/install.json" ] || [ -L "$root/install.json" ]; then ${changed}; fi`,
    ...(seed === undefined ? [] : writeManifest(seed)),
  ];
};

/**
 * Creates the root when missing and takes the install lock under the
 * caller's nonce, then checks `install.json` against the probe. A refusal
 * after this script holds the lock releases it on exit.
 */
export const renderLockScript = (
  step: LockedStep & {
    readonly probedManifest?: string;
    readonly seed?: InstallManifest;
  },
): string =>
  [
    ...prologue(step.root),
    ...lockLines(step.nonce),
    `[ ! -L "$root" ] || ${refuse("symbolicLink")}`,
    `if [ -e "$root" ] && [ ! -f "$root/install.json" ] && [ -n "$(ls -A "$root" 2>/dev/null)" ]; then ${refuse("rootForeign")}; fi`,
    'mkdir -p "$root"',
    'chmod 700 "$root"',
    `mkdir "$lock" 2>/dev/null || ${refuse("lockHeld")}`,
    `trap ${shellQuote(RELEASE_LOCK)} EXIT`,
    'printf %s "$nonce" > "$lock/owner"',
    ...expectManifest(step.probedManifest, step.seed),
    'no_link "$root/versions" "$root/runtime" "$root/profiles" "$root/run"',
    'mkdir -p "$root/versions" "$root/runtime"',
    "trap - EXIT",
  ].join("\n");

/** Releases the lock when it still holds this caller's nonce. */
export const renderUnlockScript = (step: LockedStep): string =>
  [...prologue(step.root), ...lockLines(step.nonce), RELEASE_LOCK].join("\n");

const ID_PATTERNS: Readonly<Record<Kind, RegExp>> = {
  runtime: RUNTIME_ID_PATTERN,
  versions: RELEASE_ID_PATTERN,
};

const releaseDirectory = (kind: Kind, id: string, prefix = ""): string => {
  if (!ID_PATTERNS[kind].test(id)) throw new TypeError("Invalid release id.");
  return `"$root"/${kind}/${prefix}${id}`;
};

const stagingDirectory = (kind: Kind, id: string): string =>
  releaseDirectory(kind, id, ".staging-");

/**
 * Receives one file on standard input into the staging directory and moves
 * it into place after its SHA-256 matches the plan.
 */
export const renderUploadScript = (
  step: LockedStep & {
    readonly file: PlannedFile;
    readonly id: string;
    readonly kind: Kind;
  },
): string => {
  if (
    !PATH_SEGMENT_PATTERN.test(step.file.name) ||
    !SHA256_PATTERN.test(step.file.sha256)
  ) {
    throw new TypeError("The planned file is invalid.");
  }
  const staging = stagingDirectory(step.kind, step.id);
  const target = `${staging}/${shellQuote(step.file.name)}`;
  return [
    ...lockedPrologue(step),
    `no_link "$root"/${step.kind} ${staging}`,
    `mkdir -p ${staging}`,
    `rm -f ${target}.partial`,
    `cat > ${target}.partial`,
    `if [ "$(sha256sum ${target}.partial | cut -d ' ' -f 1)" != ${shellQuote(step.file.sha256)} ]; then rm -f ${target}.partial; ${refuse("uploadCorrupt")}; fi`,
    `chmod ${step.file.mode} ${target}.partial`,
    `mv -f ${target}.partial ${target}`,
  ].join("\n");
};

/** A path inside a release: plain segments, no `.` or `..`. */
const isPlainRelativePath = (path: string): boolean =>
  path.split("/").every((segment) => PATH_SEGMENT_PATTERN.test(segment)) &&
  path.length <= 512;

const requirePlainFiles = (
  files: readonly { readonly path: string; readonly sha256: string }[],
): void => {
  if (
    !files.every(
      (file) =>
        isPlainRelativePath(file.path) && SHA256_PATTERN.test(file.sha256),
    )
  ) {
    throw new TypeError("A planned file has an unsafe path or digest.");
  }
};

/** The folders between the staging release and `directory`, which `rm -rf` and `mkdir -p` would follow. */
const ancestors = (staging: string, directory: string): readonly string[] => {
  const segments = directory.split("/");
  return segments
    .slice(0, -1)
    .map((_, index) => `${staging}/${segments.slice(0, index + 1).join("/")}`);
};

/**
 * Receives a tar of a folder of the release (the managed worker package, the
 * local panel) on standard input, unpacks it into `directory` of the staging
 * release and checks every file against the plan.
 */
export const renderPackageUploadScript = (
  step: LockedStep & {
    readonly directory: typeof AGENT_DIRECTORY | typeof PANEL_DIRECTORY;
    readonly id: string;
    readonly tree: FileTree;
  },
): string => {
  requirePlainFiles(step.tree.files);
  const staging = stagingDirectory("versions", step.id);
  const target = `${staging}/${step.directory}`;
  return [
    ...lockedPrologue(step),
    `no_link "$root"/versions ${[staging, ...ancestors(staging, step.directory)].join(" ")}`,
    `rm -rf -- ${target}`,
    `mkdir -p ${target}`,
    `tar -xf - -C ${target} --no-same-owner`,
    ...hereDocument(
      `(cd ${target} && sha256sum -c --quiet - >&2) << || ${refuse("uploadCorrupt")}`,
      checksumLines(step.tree.files),
    ),
  ].join("\n");
};

type CommitInput = {
  /** Lines that arrange the staging directory before it moves into place. */
  readonly arrange: readonly string[];
  /** The SHA256SUMS content the plan expects, relative to the directory. */
  readonly checksums: string;
  readonly id: string;
  readonly kind: Kind;
};

/**
 * Holds the SHA256SUMS the plan expects in `$expected`: the script carries
 * one copy of the list and uses it twice.
 */
const expectChecksums = (input: CommitInput): readonly string[] => [
  ...hereDocument("expected=$(cat <<", input.checksums),
  ")",
];

const placeStaging = (input: CommitInput): readonly string[] => {
  const staging = stagingDirectory(input.kind, input.id);
  return [
    `if [ ! -d ${releaseDirectory(input.kind, input.id)} ]; then`,
    `no_link ${staging}`,
    `[ -d ${staging} ] || ${refuse("uploadMissing")}`,
    ...input.arrange,
    `rm -f ${staging}/${CHECKSUM_FILE}`,
    `printf '%s\\n' "$expected" > ${staging}/${CHECKSUM_FILE}`,
    `chmod 700 ${staging}`,
    "holds_lock",
    `mv ${staging} ${releaseDirectory(input.kind, input.id)}`,
    "fi",
  ];
};

/** The directory's SHA256SUMS must equal the plan's, and every file must match it. */
const verifyPlaced = (input: CommitInput): readonly string[] => {
  const final = releaseDirectory(input.kind, input.id);
  return [
    `no_link ${final} ${final}/${CHECKSUM_FILE}`,
    `printf '%s\\n' "$expected" | cmp -s - ${final}/${CHECKSUM_FILE} || ${refuse("releaseMismatch")}`,
    `(cd ${final} && sha256sum -c --quiet ${CHECKSUM_FILE} >&2) || ${refuse("releaseCorrupt")}`,
  ];
};

/** The release's `bin/maia`, which runs its CLI on its runtime. */
const cliLauncher = (plan: InstallPlan): string =>
  renderCliLauncher({
    cli: `${plan.release.directory}/${CLI_FILE}`,
    runtime: `${plan.runtime.directory}/bin/${RUNTIME_FILE}`,
  });

/** A folder's files as the release's checksum list names them. */
const treeChecksums = (directory: string, tree?: FileTree) =>
  (tree?.files ?? []).map((file) => ({
    path: `${directory}/${file.path}`,
    sha256: file.sha256,
  }));

const releaseCommit = (plan: InstallPlan): CommitInput => {
  const files = plan.release.files.map((file) => ({
    path: file.name,
    sha256: file.sha256,
  }));
  requirePlainFiles(files);
  const staging = stagingDirectory("versions", plan.release.id);
  const launcher = cliLauncher(plan);
  return {
    arrange: [
      `no_link ${staging}/bin`,
      `mkdir -p ${staging}/bin`,
      ...writeFile(`${staging}/${CLI_LAUNCHER}`, launcher),
      `chmod 700 ${staging}/${CLI_LAUNCHER}`,
    ],
    checksums: checksumLines([
      ...files,
      {
        path: CLI_LAUNCHER,
        sha256: createHash("sha256").update(launcher).digest("hex"),
      },
      ...treeChecksums(AGENT_DIRECTORY, plan.release.agent),
      ...treeChecksums(PANEL_DIRECTORY, plan.release.panel),
    ]),
    id: plan.release.id,
    kind: "versions",
  };
};

const runtimeCommit = (plan: InstallPlan): CommitInput => {
  const staging = stagingDirectory("runtime", plan.runtime.id);
  return {
    arrange: [
      `no_link ${staging}/bin`,
      `mkdir -p ${staging}/bin`,
      `mv -f ${staging}/${RUNTIME_FILE} ${staging}/bin/${RUNTIME_FILE}`,
    ],
    checksums: checksumLines([
      { path: `bin/${RUNTIME_FILE}`, sha256: plan.runtime.file.sha256 },
    ]),
    id: plan.runtime.id,
    kind: "runtime",
  };
};

/** Runs a pinned program, in a subshell, with no inherited Node.js options. */
const cleanEnvironment = (command: string): string =>
  `${UNSET_NODE_ENVIRONMENT}; ${command}`;

/**
 * Records the release in the manifest, then moves verified staging
 * directories into place (or re-verifies the ones already there) and proves
 * the pinned runtime runs the bundle and, through `bin/maia`, the CLI. Listing a directory before
 * it exists is harmless; a directory on disk that no manifest lists would not be.
 */
export const renderCommitScript = (
  step: LockedStep & { readonly plan: InstallPlan },
): string => {
  const runtime = shellQuote(
    `${step.plan.runtime.directory}/bin/${RUNTIME_FILE}`,
  );
  const release = step.plan.release.directory;
  return [
    ...lockedPrologue(step),
    ...writeManifest(step.plan.stagedManifest),
    ...[releaseCommit(step.plan), runtimeCommit(step.plan)].flatMap((input) => [
      ...expectChecksums(input),
      ...placeStaging(input),
      ...verifyPlaced(input),
    ]),
    `version=$(${cleanEnvironment(`${runtime} ${shellQuote(`${release}/${BUNDLE_FILE}`)} --json version`)}) || ${refuse("runtimeFailed")}`,
    `printf 'version=%s\\n' "$version"`,
    // The CLI as worker MCP starts it: through bin/maia, from a neutral cwd.
    `cli=$(cd / && ${shellQuote(`${release}/${CLI_LAUNCHER}`)} --json version) || ${refuse("cliFailed")}`,
    `printf 'cli=%s\\n' "$cli"`,
  ].join("\n");
};

const activeRelease = (manifest: InstallManifest): InstalledRelease => {
  const release = manifest.releases.find(
    (entry) => entry.id === manifest.active,
  );
  if (release === undefined) {
    throw new TypeError("The manifest lists no active release.");
  }
  return release;
};

const verifyInstalled = (release: InstalledRelease): readonly string[] =>
  [
    releaseDirectory("versions", release.id),
    releaseDirectory("runtime", release.runtime),
  ].map(
    (directory) =>
      `{ [ -d ${directory} ] && [ ! -L ${directory} ] && (cd ${directory} && sha256sum -c --quiet ${CHECKSUM_FILE} >&2); } || ${refuse("releaseCorrupt")}`,
  );

/**
 * Writes the bridge launcher, which names no release, so it never changes
 * between releases.
 */
const writeLauncher = (service: ServiceDefinition): readonly string[] => [
  `launcher=${shellQuote(service.launcherPath)}`,
  ...writeFile('"$launcher.maia-new"', renderLauncher(service)),
  'chmod 700 "$launcher.maia-new"',
  'mv -f "$launcher.maia-new" "$launcher"',
];

const CURRENT = `"$root/${CURRENT_LINK}"`;

/**
 * Writes the target release's entry script inside its own directory, where
 * nothing runs it until the link points there. A script that differs from the
 * one of the release that already runs marks a restart.
 */
const writeReleaseLaunch = (
  service: ServiceDefinition,
  releaseId: string,
): readonly string[] => [
  `launch=${releaseDirectory("versions", releaseId)}/${LAUNCH_FILE}`,
  'no_link "$launch" "$launch.maia-new"',
  ...writeFile('"$launch.maia-new"', renderReleaseLaunch(service)),
  'chmod 700 "$launch.maia-new"',
  `if cmp -s "$launch.maia-new" "$launch"; then rm -f "$launch.maia-new"; else if [ "$(readlink ${CURRENT} 2>/dev/null)" = "versions/${releaseId}" ]; then changed=1; : >> "$pending"; fi; mv -f "$launch.maia-new" "$launch"; fi`,
];

// GNU mv replaces the link itself with -T, BSD mv with -h; plain mv would move the new link into the release directory.
// The script probes the flag once, before any check, so nothing but the rename runs after the last one.
const PROBE_RENAME =
  "if mv --version >/dev/null 2>&1; then rename_link=-fT; else rename_link=-fh; fi";
const RENAME_LINK = `mv "$rename_link" "$root/.${CURRENT_LINK}.maia-new" ${CURRENT}`;

/**
 * Creates `current` for the release that already runs, when no link exists
 * (the older layout, which names that release in its unit and bridge). The
 * link changes nothing the service reads. A single line, so an interruption
 * never cuts a block. `check` runs right before the rename; when it fails,
 * the staged link goes and the script refuses.
 */
const startLink = (releaseId: string, check?: string): readonly string[] => [
  `if [ -e ${CURRENT} ] || [ -L ${CURRENT} ]; then :; else changed=1; : >> "$pending"; sync; rm -f "$root/.${CURRENT_LINK}.maia-new"; ln -s "versions/${releaseId}" "$root/.${CURRENT_LINK}.maia-new"; holds_lock; ${check === undefined ? "" : `${check} || { rm -f "$root/.${CURRENT_LINK}.maia-new" 2>/dev/null || :; fail "$profile_config_refusal"; }; `}${RENAME_LINK}; fi`,
];

/**
 * The switch: one rename(2) of a fresh link over `current`. Everything the
 * service reads stands ready before it, and the rename writes no file. A link
 * that moves marks a restart first, so a retry after an interruption between
 * the rename and the restart still restarts the Node.
 */
const switchRelease = (releaseId: string): readonly string[] => [
  `if [ -e ${CURRENT} ] && [ ! -L ${CURRENT} ]; then ${refuse("currentForeign")}; fi`,
  `if [ "$(readlink ${CURRENT} 2>/dev/null)" != "versions/${releaseId}" ]; then changed=1; : >> "$pending"; fi`,
  `rm -f "$root/.${CURRENT_LINK}.maia-new"`,
  `ln -s "versions/${releaseId}" "$root/.${CURRENT_LINK}.maia-new"`,
  "holds_lock",
  RENAME_LINK,
];

/**
 * An existing `current` must name the release this activation installs, the
 * one it replaces or the one that runs under the older layout; anything else
 * is unknown state, and the script stops before it writes.
 */
const guardPointer = (known: readonly string[]): readonly string[] => [
  `if [ -L ${CURRENT} ] && ${known
    .map((id) => `[ "$(readlink ${CURRENT})" != "versions/${id}" ]`)
    .join(" && ")}; then ${refuse("currentUnknown")}; fi`,
];

/** Refuses a unit file that is a link, has no Maia header or serves another root. */
const guardUnitFile = (
  pathVariable: string,
  service: ServiceLocation,
): readonly string[] => [
  `if [ -L "$${pathVariable}" ]; then ${refuse("symbolicLink")}; fi`,
  `if [ -e "$${pathVariable}" ] && ! head -n 1 "$${pathVariable}" | grep -qxF ${shellQuote(MANAGED_HEADER)}; then ${refuse("unitForeign")}; fi`,
  `if [ -e "$${pathVariable}" ] && ! grep -qxF ${shellQuote(`WorkingDirectory=${service.workingDirectory}`)} "$${pathVariable}"; then ${refuse("unitOtherRoot")}; fi`,
];

/**
 * Names the Node unit and the helper unit, which share a directory, and
 * refuses either file before Maia writes anything.
 */
const unitLocation = (service: ServiceLocation): readonly string[] => [
  `unit_dir=${shellQuote(service.unitPath.slice(0, service.unitPath.lastIndexOf("/")))}`,
  `unit=${shellQuote(service.unitName)}`,
  'unit_path="$unit_dir/$unit"',
  `helper=${shellQuote(service.helperUnitName)}`,
  'helper_path="$unit_dir/$helper"',
  ...guardUnitFile("unit_path", service),
  ...guardUnitFile("helper_path", service),
];

const PROFILE_CONFIG_FAILED: RefusalId = "profileConfigFailed";
const PROFILE_CONFIG_NOT_FILE: RefusalId = "profileConfigNotFile";

/**
 * Gives the named profile of a first install its own empty `config.toml`,
 * private to the user (the prologue's umask), so an upgrade, a reinstall
 * or a rollback never runs it and its refusals never reach their recovery.
 * The profile is new while its state folder lists empty and the home has
 * no `config.toml` whose settings, such as another `runtime.root`, the
 * profile could be reading; a retry after an interrupted first install
 * still finds it new. The link in fails when a file holds the name, so an
 * existing one is never replaced, and GNU `ln -T` never links into a
 * folder that took it. Whatever the link did, the name has to hold a
 * regular file, a concurrent writer's counting as made, and the draft is
 * gone. A draft an earlier attempt could not remove is the file's other
 * name, and goes. Any other entry at the draft's name, even an empty
 * file, may not be Maia's: the script refuses and leaves it in place. It
 * writes its own draft where the name is free, with `noclobber`, holds it
 * open, and before the link and the removal requires the name to hold that
 * file (`-ef` with descriptor 3; never without /proc). `rm` works by name,
 * so it takes a file put there after that last check. When `ls`
 * cannot list the state folder, a draft step fails or the name holds no
 * regular file, the script refuses before it switches the release; so
 * does a folder, link or other non-regular file already at the name,
 * which its Node could not read.
 *
 * `profile_config` says what the name must hold from then on: `new` and
 * `kept` a regular file, made now or found, `skip` a regular file or
 * nothing. `profile_config_ok` checks it where this block ends, again
 * before `startLink` and once more right before its rename, so a name
 * removed or replaced by a link meanwhile still refuses.
 */
const profileConfig = (
  service: ServiceLocation,
  profile: string,
): readonly string[] =>
  profile === DEFAULT_INSTALL_PROFILE
    ? []
    : [
        `config=${shellQuote(`${service.workingDirectory}/config.toml`)}; pdraft="$config.maia-new"`,
        `profile_state=${shellQuote(`${service.workingDirectory}/state`)}`,
        'no_link "$config" "$pdraft"',
        `profile_config=skip; profile_config_refusal=${PROFILE_CONFIG_NOT_FILE}`,
        'profile_config_ok() { [ ! -L "$config" ] && { [ -f "$config" ] || { [ "$profile_config" = skip ] && [ ! -e "$config" ]; }; }; }',
        'if [ -e "$config" ]; then profile_config=kept; fi',
        `if [ "$profile_config" = skip ] && { [ -e "$pdraft" ] || [ -L "$pdraft" ]; }; then ${refuse("profileConfigDraft")}; fi`,
        `if [ "$profile_config" = kept ] && [ -e "$pdraft" ]; then { [ -f "$pdraft" ] && [ "$pdraft" -ef "$config" ] && rm -f "$pdraft" 2>/dev/null; } || ${refuse("profileConfigDraft")}; fi`,
        'if [ "$profile_config" = skip ] && [ ! -e "$root/config.toml" ]; then',
        // The marker keeps an entry named by newlines from reading as none.
        `  entries=$(ls -A "$profile_state" && echo .) || ${refuse("profileStateUnreadable")}`,
        '  if [ "$entries" = . ]; then',
        `    profile_config=new; profile_config_refusal=${PROFILE_CONFIG_FAILED}`,
        // `command` turns a failed redirection into a refusal. While descriptor 3 holds the
        // draft, ext4 cannot give its inode number to another file.
        `    set -C; { command exec 3> "$pdraft"; } 2>/dev/null || { set +C; ${refuse("profileConfigFailed")}; }; set +C`,
        "    if ln --version >/dev/null 2>&1; then link_flag=-T; else link_flag=; fi",
        '    draft_held() { [ ! -L "$pdraft" ] && [ -f "$pdraft" ] && [ "$pdraft" -ef /proc/self/fd/3 ]; }',
        `    if [ -e "$pdraft" ] || [ -L "$pdraft" ]; then draft_held || ${refuse("profileConfigDraft")}; else ${refuse("profileConfigFailed")}; fi`,
        '    ln $link_flag "$pdraft" "$config" 2>/dev/null || :',
        // Anything else at the draft's name now is not this attempt's: it stays, and refuses.
        `    if [ -e "$pdraft" ] || [ -L "$pdraft" ]; then draft_held || ${refuse("profileConfigDraft")}; rm -f "$pdraft" 2>/dev/null || ${refuse("profileConfigFailed")}; fi`,
        "    exec 3>&-",
        "  fi",
        "fi",
        ...profileConfigCheck(profile),
      ];

/** The check `profileConfig` defines, as a shell command; none for the default profile. */
const profileConfigTest = (profile: string): string | undefined =>
  profile === DEFAULT_INSTALL_PROFILE ? undefined : "profile_config_ok";

/** Refuses when the name no longer holds what `profile_config` requires. */
const profileConfigCheck = (profile: string): readonly string[] => {
  const check = profileConfigTest(profile);
  return check === undefined
    ? []
    : [`${check} || fail "$profile_config_refusal"`];
};

/** A first install's profile config steps; none for any other activation. */
const profileSteps = (step: ActivateStep) =>
  step.firstInstall === true
    ? {
        check: profileConfigCheck(step.manifest.profile),
        provision: profileConfig(step.service, step.manifest.profile),
        test: profileConfigTest(step.manifest.profile),
      }
    : { check: [], provision: [], test: undefined };

/**
 * `.restart-pending` in the profile directory marks a change that needs a
 * restart. It stays until a restart succeeds, so a retry after a failure
 * between the change and the restart still restarts the Node.
 */
const restartState = (service: ServiceLocation): readonly string[] => [
  `no_link "$root/profiles" ${shellQuote(service.workingDirectory)} ${shellQuote(`${service.workingDirectory}/state`)} "$root/run"`,
  `mkdir -p ${shellQuote(`${service.workingDirectory}/state`)} "$root/run"`,
  `chmod 700 ${shellQuote(service.workingDirectory)} "$root/run"`,
  `pending=${shellQuote(`${service.workingDirectory}/.restart-pending`)}`,
  `ledger=${shellQuote(`${service.workingDirectory}/${CRASH_LEDGER}`)}`,
  'no_link "$pending"',
  "changed=0",
];

/**
 * Writes the unit when it differs. It names no release, so it differs
 * on the first install under this layout or when Maia's unit text changes.
 */
const writeUnit = (
  service: ServiceDefinition,
  description: string,
): readonly string[] => [
  'mkdir -p "$unit_dir"',
  ...writeFile('"$unit_dir/.$unit.maia-new"', renderUnit(service, description)),
  "holds_lock",
  'if cmp -s "$unit_dir/.$unit.maia-new" "$unit_path"; then rm -f "$unit_dir/.$unit.maia-new"; else changed=1; : >> "$pending"; mv -f "$unit_dir/.$unit.maia-new" "$unit_path"; fi',
];

/**
 * Writes the helper unit when it differs. A new or changed helper unit never
 * marks a restart: the Node unit stays unchanged, and the reload gives a
 * running helper unit its new stop settings without stopping it.
 */
const writeHelperUnit = (
  service: ServiceDefinition,
  description: string,
): readonly string[] => [
  "holds_lock",
  'mkdir -p "$unit_dir"',
  ...writeFile(
    '"$unit_dir/.$helper.maia-new"',
    renderHelperUnit(service, description),
  ),
  "holds_lock",
  'if cmp -s "$unit_dir/.$helper.maia-new" "$helper_path"; then rm -f "$unit_dir/.$helper.maia-new"; else mv -f "$unit_dir/.$helper.maia-new" "$helper_path"; fi',
  "holds_lock",
];

const RELOAD_UNITS = `systemctl --user daemon-reload || ${refuse("systemdReloadFailed")}`;

/**
 * Enables the helper unit and starts it when it stopped; never restarts it,
 * because a restart would end every helper in it.
 */
const START_HELPER = [
  `systemctl --user is-enabled --quiet "$helper" 2>/dev/null || systemctl --user enable "$helper" 2>&1 || ${refuse("systemdEnableFailed")}`,
  `systemctl --user is-active --quiet "$helper" || { systemctl --user reset-failed "$helper" 2>/dev/null || true; systemctl --user start "$helper" || ${refuse("systemdStartFailed")}; }`,
];

const START_SERVICE = [
  "holds_lock",
  ...START_HELPER,
  `systemctl --user is-enabled --quiet "$unit" 2>/dev/null || systemctl --user enable "$unit" 2>&1 || ${refuse("systemdEnableFailed")}`,
  `if [ "$changed" = 1 ] || [ -e "$pending" ] || ! systemctl --user is-active --quiet "$unit"; then systemctl --user reset-failed "$unit" 2>/dev/null || true; systemctl --user restart "$unit" || ${refuse("systemdRestartFailed")}; rm -f "$pending" "$ledger"; restarted=1; else restarted=0; fi`,
  `printf 'changed=%s\\nrestarted=%s\\n' "$changed" "$restarted"`,
];

/**
 * Moves the bridge launcher and the unit to the fixed entry point. Both
 * resolve to the release `current` names, which is the release that runs,
 * so they never name different releases. One `sync` makes the renames
 * durable before systemd reloads.
 */
const migrateEntryPoints = (
  service: ServiceDefinition,
  description: string,
): readonly string[] => [
  ...writeLauncher(service),
  ...writeUnit(service, description),
  "sync",
  "holds_lock",
  // Unconditional: a retry after an interruption between the unit rename and the reload must reload before the switch.
  RELOAD_UNITS,
];

/** The releases a `current` link may name when an activation starts. */
const knownReleases = (
  manifest: InstallManifest,
  runningId: string,
): readonly string[] => [
  ...new Set([
    activeRelease(manifest).id,
    runningId,
    ...(manifest.previous === undefined ? [] : [manifest.previous]),
  ]),
];

/** What an activation needs: the locked install, its manifest and unit, and the release running now. */
type ActivateStep = LockedStep & {
  readonly description: string;
  /** A first install's activation, the one that may seed the profile's `config.toml`. */
  readonly firstInstall?: boolean;
  readonly manifest: InstallManifest;
  readonly running?: RunningRelease;
  readonly service: ServiceDefinition;
};

/**
 * Points the service at one release in three stages, so the unit, the bridge
 * and `current` never name different releases:
 * 1. the release that runs gets its entry script and, under the older
 *    layout, the `current` link;
 * 2. the bridge launcher and the unit move to the fixed entry point (they
 *    name no release, so they change on the first install under this layout
 *    alone);
 * 3. the target's entry script goes into its directory, then one rename moves
 *    `current` there. A `sync` before and after the rename makes the target
 *    and the pointer durable in that order.
 * The helper unit goes first, so an install that cannot write it fails
 * before anything of the Node changes. The manifest and systemd follow. The
 * unit restarts when anything it runs changed or it stays down, so a second
 * run with the same release changes nothing; a running helper unit keeps
 * running, and a stopped one starts.
 */
export const renderActivateScript = (step: ActivateStep): string => {
  const release = activeRelease(step.manifest);
  const running = step.running ?? { id: release.id, service: step.service };
  const profile = profileSteps(step);
  return [
    ...lockedPrologue(step),
    PROBE_RENAME,
    ...verifyInstalled(release),
    ...guardPointer(knownReleases(step.manifest, running.id)),
    ...unitLocation(step.service),
    ...restartState(step.service),
    ...profile.provision,
    ...writeHelperUnit(step.service, step.description),
    ...writeReleaseLaunch(running.service, running.id),
    ...profile.check,
    ...startLink(running.id, profile.test),
    ...migrateEntryPoints(step.service, step.description),
    ...(running.id === release.id
      ? []
      : writeReleaseLaunch(step.service, release.id)),
    "sync",
    ...switchRelease(release.id),
    "sync",
    ...writeManifest(step.manifest),
    ...START_SERVICE,
  ].join("\n");
};

const RESTORE_MARKER = ".restore-marker-";
/** The backup name the Node writes: `migration-v<version>-<32 hex digits>.sqlite`. */
const BACKUP_FILES = `migration-v*-${"?".repeat(32)}.sqlite`;

/** Opens the backup without write access, with the pinned runtime; exit status 0 means `PRAGMA quick_check` says ok. */
const QUICK_CHECK =
  'const { DatabaseSync } = require("node:sqlite"); const database = new DatabaseSync(process.argv[1], { readOnly: true }); const rows = database.prepare("PRAGMA quick_check").all(); process.exit(rows.length === 1 && rows[0].quick_check === "ok" ? 0 : 1);';

/** How long a read of the live database waits for a lock: each attempt waits `timeoutMs`, then the next starts `pauseSeconds` later. */
export type BusyBound = {
  readonly attempts: number;
  readonly pauseSeconds: number;
  readonly timeoutMs: number;
};

/** About 11 s at most, in one place: before the drain, so no hold or Session snapshot waits on it. */
export const DEFAULT_BUSY_BOUND: BusyBound = {
  attempts: 3,
  pauseSeconds: 1,
  timeoutMs: 3000,
};

/** Exit status of the version reader when SQLite stayed busy; any other failure exits 1. */
const BUSY_EXIT = 3;

/**
 * Prints the schema version (`PRAGMA user_version`) of the database in
 * `process.argv[1]`, opened without write access and waiting up to `timeoutMs`
 * for a lock. Any code of the BUSY family (the low byte of the result code is
 * 5, so 261 `BUSY_RECOVERY` counts) exits 3.
 */
const versionQuery = (timeoutMs: number) =>
  `const { DatabaseSync } = require("node:sqlite"); try { const database = new DatabaseSync(process.argv[1], { readOnly: true, timeout: ${String(timeoutMs)} }); process.stdout.write(String(database.prepare("PRAGMA user_version").get().user_version)); } catch (error) { process.exit(Number.isInteger(error.errcode) && (error.errcode & 255) === 5 ? ${String(BUSY_EXIT)} : 1); }`;

/**
 * Shell that sets the variable to the schema version of the database in the
 * file, or to nothing when it does not answer, and `<variable>_busy` to 1 when
 * the last attempt found the database locked. The loop reads again after a
 * busy answer, up to the bound; the reader's own timeout already waits inside
 * SQLite, and the loop covers a BUSY that SQLite returns without waiting.
 */
const readVersion = (
  runtime: string,
  target: {
    readonly bound: BusyBound;
    readonly database: string;
    readonly variable: string;
  },
) => {
  const { bound, database, variable } = target;
  const read = cleanEnvironment(
    `${shellQuote(runtime)} -e ${shellQuote(versionQuery(bound.timeoutMs))} ${database}`,
  );
  return [
    `${variable}=""; ${variable}_busy=0; tries=0`,
    `while [ "$tries" -lt ${String(bound.attempts)} ]; do tries=$((tries + 1)); status=0; answer=$(${read} 2>/dev/null) || status=$?`,
    `case $status in 0) ${variable}=$answer; ${variable}_busy=0; break;; ${String(BUSY_EXIT)}) ${variable}_busy=1; [ "$tries" -ge ${String(bound.attempts)} ] || sleep ${String(bound.pauseSeconds)};; *) ${variable}_busy=0; break;; esac; done`,
    `case $${variable} in ''|*[!0-9]*) ${variable}="";; esac`,
  ].join("; ");
};

/**
 * Takes the restore point before the swap: a marker file named by the
 * install's lock nonce. It holds the schema version of the database and the
 * migration backups that exist now, and ends with an `end` line. The script
 * writes a draft and renames it into place, so a script that dies half way
 * leaves no marker, and the restore also refuses a marker without its `end`
 * line. The restore treats any other backup as made by this update, whatever
 * its file time says, and compares the version to tell whether the update
 * migrated. An older marker goes, so a marker never outlives its install
 * attempt.
 */
export const renderMarkRestorePointScript = (
  step: LockedStep & {
    readonly busy?: BusyBound;
    readonly runtime: string;
    readonly workingDirectory: string;
  },
): string =>
  [
    ...lockedPrologue(step),
    `wd=${shellQuote(step.workingDirectory)}`,
    'no_link "$wd"',
    "holds_lock",
    `rm -f "$wd"/${RESTORE_MARKER}*`,
    `draft="$wd/${RESTORE_MARKER}draft-$nonce"`,
    ': > "$draft"',
    ...findDatabases(),
    `printf 'databases=%s\\n' "$count" >> "$draft"`,
    'if [ "$count" = 1 ]; then ' +
      readVersion(step.runtime, {
        bound: step.busy ?? DEFAULT_BUSY_BOUND,
        database: '"$dir/maia.sqlite"',
        variable: "marked",
      }) +
      `; if [ "$marked_busy" = 1 ]; then rm -f "$draft"; ${refuse("restorePointBusy")}; fi` +
      `; [ -z "$marked" ] || printf 'version=%s\\n' "$marked" >> "$draft"; fi`,
    ...listBackups(),
    `printf 'end\\n' >> "$draft"`,
    `mv -- "$draft" "$wd/${RESTORE_MARKER}$nonce"`,
  ].join("\n");

/**
 * Writes the name of each migration backup into the draft. A directory that
 * exists but denies read or search access would list none, and a restore would
 * then take an old backup for this update's, so it refuses and leaves no marker.
 */
const listBackups = (profiles = '"$states"/*'): readonly string[] => [
  `unreadable() { rm -f "$draft"; ${refuse("restorePointUnreadable")}; }`,
  'readable() { [ -r "$1" ] && [ -x "$1" ]; }',
  'states="$wd/state/maia/state"',
  'if [ -d "$states" ]; then readable "$states" || unreadable; fi',
  `for profile in ${profiles}; do [ -d "$profile" ] || continue; readable "$profile" || unreadable; backups="$profile/migration-backups"; [ -d "$backups" ] || continue; readable "$backups" || unreadable; for f in "$backups"/${BACKUP_FILES}; do [ -f "$f" ] && printf '%s\\n' "\${f##*/}" >> "$draft"; done; done`,
];

/** Every profile database below a remote install's working directory. */
const REMOTE_DATABASES = '"$wd"/state/maia/state/*/maia.sqlite';

/** Counts the profile databases among `candidates`, and names the last as `$dir`. */
const findDatabases = (candidates = REMOTE_DATABASES): readonly string[] => [
  'dir=""; count=0',
  `for candidate in ${candidates}; do [ -f "$candidate" ] || continue; dir=\${candidate%/maia.sqlite}; count=$((count + 1)); done`,
];

/** A marker that is missing, a link or without its `end` line answers `restore=unsafe`. */
const MARKER_COMPLETE = `if [ ! -f "$marker" ] || [ -L "$marker" ] || ! grep -qx end "$marker"; then printf 'restore=unsafe\\nreason=no_marker\\n'; exit 0; fi`;

/**
 * A missing or unfinished restore point is `restore=unsafe`: the restore cannot
 * tell whether the update migrated. The marker is the one this install made;
 * a rollback after the install finished (`latest`) takes the one the last
 * install left, which each install replaces.
 */
const requireMarker = (latest: boolean): readonly string[] => [
  latest
    ? `marker=""; for candidate in "$wd/${RESTORE_MARKER}"${"?".repeat(32)}; do [ -f "$candidate" ] && marker=$candidate; done`
    : 'marker="$wd/' + RESTORE_MARKER + '$nonce"',
  MARKER_COMPLETE,
];

/** Stops one unit by shell variable and checks that systemd reports it down. */
const stopAndCheck = (variable: string): readonly string[] => [
  `systemctl --user stop "$${variable}" || ${refuse("systemdStopFailed")}`,
  `active=$(systemctl --user show -p ActiveState --value "$${variable}" 2>/dev/null) || active=""`,
  `case "$active" in inactive|failed) ;; *) ${refuse("systemdStopFailed")} ;; esac`,
];

/**
 * Stops the Node unit and checks that it stopped. Everything after reads a
 * database that no Node can change, and the unit stays down through the
 * rollback's activation: a Node that kept running, or that its supervisor
 * restarted, could migrate after a read and before the old release starts.
 * The helper unit keeps running, and with it the Sessions it holds.
 */
const stopUnit = (): readonly string[] => [
  "holds_lock",
  ...stopAndCheck("unit"),
  "holds_lock",
];

/**
 * Stops the helper unit when this install has one, after the Node unit and
 * once the restore is about to replace the database: the helpers it ends
 * belong to a database that is about to go. A rollback that restores nothing
 * never gets here, so its Sessions live on as through an update.
 */
const stopHelperUnit = (): readonly string[] => [
  'if [ -e "$helper_path" ]; then',
  ...stopAndCheck("helper").map((line) => `  ${line}`),
  "fi",
  "holds_lock",
];

/** The restore's answer to no database: none to restore when the restore point saw none either. */
const DATABASE_GONE = `if [ "$(sed -n 's/^databases=//p' "$marker" | head -n 1)" = 0 ]; then printf 'restore=none\\n'; else printf 'restore=unsafe\\nreason=database_gone\\n'; fi`;

/**
 * The one profile state directory below the working directory. More than one
 * database is `restore=unsafe`: the restore cannot tell which the update
 * migrated. `noDatabase` is the shell that answers when none exists.
 */
const findStateDirectory = (
  noDatabase = DATABASE_GONE,
  candidates = REMOTE_DATABASES,
): readonly string[] => [
  ...findDatabases(candidates),
  `if [ "$count" = 0 ]; then ${noDatabase}; exit 0; fi`,
  `if [ "$count" != 1 ]; then printf 'restore=unsafe\\nreason=many_databases\\n'; exit 0; fi`,
  'no_link "$dir" "$dir/maia.sqlite" "$dir/migration-backups"',
];

/**
 * The schema version decides whether the update migrated: the same as at the
 * restore point leaves the database alone, whatever backups exist (a Node
 * that crashes on every start writes one each time). Any other version, or a
 * version that does not answer, needs a backup. `unchanged` is the test that
 * needs none.
 */
const compareVersions = (
  runtime: string,
  unchanged: "-eq" | "-le" = "-eq",
): readonly string[] => [
  `marked=$(sed -n 's/^version=//p' "$marker" | head -n 1)`,
  readVersion(runtime, {
    bound: DEFAULT_BUSY_BOUND,
    database: '"$dir/maia.sqlite"',
    variable: "live",
  }),
  `if [ -z "$marked" ] || [ -z "$live" ]; then printf 'restore=unsafe\\nreason=no_version\\n'; exit 0; fi`,
  `if [ "$live" ${unchanged} "$marked" ]; then printf 'restore=none\\n'; exit 0; fi`,
];

/** The answer for a database the update migrated past the restore point's schema. */
const MIGRATED = `printf 'restore=unsafe\\nreason=migrated\\nmarked=%s\\nlive=%s\\n' "$marked" "$live"`;

/**
 * The backups this update made: those the marker does not list, taken at the
 * version of the restore point, the state from before the first migration.
 * When two qualify, the older file wins, and a tie goes to the first name.
 * With none, the restore cannot return the database and is unsafe.
 */
const pickBackup = (): readonly string[] => [
  'backup=""',
  `for f in "$dir"/migration-backups/${BACKUP_FILES}; do [ -f "$f" ] && [ ! -L "$f" ] || continue; grep -qxF -- "\${f##*/}" "$marker" && continue; v=\${f##*/migration-v}; v=\${v%%-*}; case $v in ''|*[!0-9]*) continue;; esac; [ "$v" -eq "$marked" ] || continue; if [ -z "$backup" ] || [ "$f" -ot "$backup" ]; then backup=$f; fi; done`,
  `if [ -z "$backup" ]; then ${MIGRATED}; exit 0; fi`,
  `for f in "$dir"/migration-backups/${BACKUP_FILES}; do if [ -f "$f" ] && [ ! -L "$f" ] && [ "$f" != "$backup" ] && ! grep -qxF -- "\${f##*/}" "$marker"; then printf 'other=%s\\n' "\${f##*/}"; fi; done`,
  `printf 'backup=%s\\n' "\${backup##*/}"`,
];

/** The folder that keeps the database a restore at `millis` replaced: `rolled-back-<YYYYMMDDTHHMMSSZ>`, UTC. */
export const rolledBackName = (millis: number): string =>
  `rolled-back-${new Date(millis)
    .toISOString()
    .replaceAll(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "Z")}`;

/** The newest `rolled-back-*` folders a restore keeps; the Node counts every entry of the backup directory against a limit. */
const KEPT_ROLLED_BACK = 3;

/**
 * Undoes a swap that did not finish. While `armed`, any exit of the script
 * (a refusal, `HUP`, `INT`, `TERM`) puts the write-ahead files back, removes
 * the evidence link and the folder, and drops the copy, so the live database
 * stands as before and has one name again. Once the rename committed, the
 * live file is no longer the linked one and the undo changes nothing. A step
 * of the undo that fails keeps the folder, with the link and any write-ahead
 * file still in it, and refuses as `restoreIncomplete`; the unit stays stopped.
 */
const undoOnExit = (): readonly string[] => [
  'tmp="$dir/.restore-$nonce.sqlite"; keptdir="$dir/migration-backups/$kept"; armed=1',
  'drop() { rm -f "$tmp" "$tmp-wal" "$tmp-shm"; }',
  'moveback() { for suffix in -wal -shm; do [ -e "$keptdir/maia.sqlite$suffix" ] || continue; if [ -e "$dir/maia.sqlite$suffix" ]; then bad=1; else mv "$keptdir/maia.sqlite$suffix" "$dir/" || bad=1; fi; done; }',
  `undo() { drop; if [ -e "$keptdir/maia.sqlite" ] && ! [ "$dir/maia.sqlite" -ef "$keptdir/maia.sqlite" ]; then return 0; fi; bad=0; moveback; if [ "$bad" = 0 ]; then rm -f "$keptdir/maia.sqlite" || bad=1; [ ! -d "$keptdir" ] || rmdir "$keptdir" || bad=1; fi; [ "$bad" = 0 ] || ${refuse("restoreIncomplete")}; }`,
  `trap '[ "$armed" = 0 ] || undo' EXIT`,
  "trap 'exit 129' HUP",
  "trap 'exit 130' INT",
  "trap 'exit 143' TERM",
];

/** Copies the backup beside the database and proves it, before the helper unit stops or anything moves. */
const prepareRestoreCopy = (runtime: string): readonly string[] => [
  "drop",
  `cp -- "$backup" "$tmp" || ${refuse("restoreFailed")}`,
  "sync",
  `if ! (${cleanEnvironment(`${shellQuote(runtime)} -e ${shellQuote(QUICK_CHECK)} "$tmp"`)}) >/dev/null 2>&1; then ${refuse("restoreCheckFailed")}; fi`,
  readVersion(runtime, {
    bound: DEFAULT_BUSY_BOUND,
    database: '"$tmp"',
    variable: "copied",
  }),
  `if [ -z "$copied" ] || [ "$copied" -ne "$marked" ]; then ${refuse("restoreVersionMismatch")}; fi`,
  'rm -f "$tmp-wal" "$tmp-shm"',
];

/** Removes the `rolled-back-*` folders beyond the newest three. A failure here never undoes a restore. */
const pruneRolledBack = (): readonly string[] => [
  'rolled_back="$dir/migration-backups/rolled-back-????????T??????Z"',
  'prune() { total=0; for old in $rolled_back; do if [ -d "$old" ] && [ ! -L "$old" ]; then total=$((total + 1)); fi; done; seen=0; for old in $rolled_back; do if [ -d "$old" ] && [ ! -L "$old" ]; then seen=$((seen + 1)); if [ "$seen" -le $((total - ' +
    String(KEPT_ROLLED_BACK) +
    ')) ] && [ "$old" != "$keptdir" ]; then rm -f "$old/maia.sqlite" "$old/maia.sqlite-wal" "$old/maia.sqlite-shm"; rmdir "$old" 2>/dev/null || :; fi; fi; done; }',
  "prune || :",
];

/**
 * With both units stopped (see `stopUnit` and `stopHelperUnit`), keeps the live database and its write-ahead files
 * as evidence, then renames the proven copy over it in one step. The
 * evidence link of the database comes first, because it changes nothing else.
 * Until the rename, any exit undoes the moves, so the live database never
 * stands without its log or with two names.
 */
const swapRestoredDatabase = (runtime: string): readonly string[] => [
  `mkdir "$keptdir" || ${refuse("restoreFailed")}`,
  `ln "$dir/maia.sqlite" "$keptdir/maia.sqlite" || ${refuse("restoreFailed")}`,
  'for suffix in -wal -shm; do if [ -e "$dir/maia.sqlite$suffix" ]; then mv "$dir/maia.sqlite$suffix" "$keptdir/" || ' +
    refuse("restoreFailed") +
    "; fi; done",
  `mv -f "$tmp" "$dir/maia.sqlite" || ${refuse("restoreFailed")}`,
  "armed=0",
  "sync",
  ...pruneRolledBack(),
  `printf 'restore=restored\\nkept=%s\\nstate=%s\\n' "$kept" "\${dir##*/}"`,
  `(${cleanEnvironment(`${shellQuote(runtime)} -e ${shellQuote(WRITTEN_QUERY)} "$dir/maia.sqlite" "$keptdir/maia.sqlite"`)}) 2>/dev/null || printf 'written=unknown\\n'`,
];

/**
 * Puts the migration backup an update made back in place of the database the
 * new release migrated, for an automatic rollback. The restore point decides:
 * no complete marker, or no unambiguous database, refuses it; a database at
 * the version of the restore point stays. It picks the oldest backup the
 * update made at that version and lists any other. `kept` names the folder
 * that keeps the replaced database.
 */
export const renderRestoreStateScript = (
  step: LockedStep & {
    readonly kept: string;
    readonly latest?: boolean;
    readonly runtime: string;
    readonly service: ServiceLocation;
  },
): string =>
  [
    ...lockedPrologue(step),
    ...unitLocation(step.service),
    `wd=${shellQuote(step.service.workingDirectory)}; kept=${shellQuote(step.kept)}`,
    'no_link "$wd" "$wd/state"',
    ...requireMarker(step.latest ?? false),
    ...stopUnit(),
    ...findStateDirectory(),
    ...compareVersions(step.runtime),
    ...pickBackup(),
    "holds_lock",
    ...undoOnExit(),
    ...prepareRestoreCopy(step.runtime),
    ...stopHelperUnit(),
    ...swapRestoredDatabase(step.runtime),
  ].join("\n");

/**
 * Reads whether the previous release can open the database, for a rollback
 * that does not restore. It stops no unit and writes or moves no file. No
 * database, or one not above the restore point's schema, is `restore=none`;
 * anything else is `restore=unsafe` with its `reason=` and the `state=` and
 * `backup=` the refusal names.
 */
export const renderCheckDatabaseScript = (
  step: LockedStep & {
    readonly runtime: string;
    readonly service: ServiceLocation;
  },
): string =>
  [
    ...lockedPrologue(step),
    `wd=${shellQuote(step.service.workingDirectory)}`,
    'no_link "$wd" "$wd/state"',
    ...requireMarker(true),
    ...findStateDirectory("printf 'restore=none\\n'"),
    `printf 'state=%s\\n' "\${dir##*/}"`,
    ...compareVersions(step.runtime, "-le"),
    ...pickBackup(),
    MIGRATED,
  ].join("\n");

/** The restore point `release use` keeps in a Maia home: the one its newest switch took. */
/** 32 hexadecimal digits that name one run of a script: the holder of an install lock, or a step's temporary files. */
export const scriptNonce = Effect.forEach(Array.from({ length: 32 }), () =>
  Random.nextIntBetween(0, 15),
).pipe(
  Effect.map((digits) => digits.map((digit) => digit.toString(16)).join("")),
);

export const LOCAL_RESTORE_POINT = ".restore-point";

/** The one database of the profile whose state directory is `$sd`. */
const LOCAL_DATABASE = '"$sd"/maia.sqlite';

/**
 * What a local step on one profile needs: the Maia home that keeps the
 * restore point, the profile's state directory, and the Node.js binary that
 * reads SQLite. The caller holds the release's install lock and the
 * profile's instance lock, so no Node runs on the profile.
 */
export type LocalRestoreStep = {
  readonly home: string;
  readonly nonce: string;
  readonly runtime: string;
  readonly stateDirectory: string;
};

/**
 * The prologue of a local step. The remote steps' fragments run unchanged:
 * `$wd` and `$sd` both name the profile's state directory, and `holds_lock`
 * has no remote lock to check again, because the caller's locks keep every
 * Node off the profile for the whole step.
 */
const localPrologue = (step: LocalRestoreStep): readonly string[] => {
  if (!NONCE_PATTERN.test(step.nonce)) throw new TypeError("Invalid nonce.");
  return [
    "set -eu",
    "umask 077",
    "export LC_ALL=C",
    `fail() { printf '${REMOTE_DIAGNOSTIC_PREFIX}%s\\n' "$1" >&2; exit ${String(REMOTE_REFUSAL_EXIT)}; }`,
    `no_link() { for path; do [ ! -L "$path" ] || ${refuse("symbolicLink")}; done; }`,
    "holds_lock() { :; }",
    `nonce=${shellQuote(step.nonce)}`,
    `home=${shellQuote(step.home)}; marker="$home/${LOCAL_RESTORE_POINT}"`,
    `sd=${shellQuote(step.stateDirectory)}; wd=$sd`,
    'no_link "$home" "$sd"',
  ];
};

/** The restore point must be the one taken when the home switched away from `release`; any other answers `restore=unsafe`. */
const requireSwitchFrom = (release: string): string =>
  `if [ "$(sed -n 's/^release=//p' "$marker" | head -n 1)" != ${shellQuote(release)} ] || [ "$(sed -n 's/^state=//p' "$marker" | head -n 1)" != "$sd" ]; then printf 'restore=unsafe\\nreason=other_release\\n'; exit 0; fi`;

/**
 * Takes the restore point of a local switch from `from` to `to`, in the same
 * format a remote install's marker has: the schema version of the database,
 * the migration backups that exist now, the two releases, the state
 * directory and an `end` line. The new restore point replaces the old one by
 * rename, so a step that fails half way leaves the old one in place.
 */
export const renderLocalMarkRestorePointScript = (
  step: LocalRestoreStep & { readonly from: string; readonly to: string },
): string =>
  [
    ...localPrologue(step),
    `draft="$home/${LOCAL_RESTORE_POINT}.draft-$nonce"`,
    ': > "$draft"',
    ...findDatabases(LOCAL_DATABASE),
    `printf 'databases=%s\\n' "$count" >> "$draft"`,
    'if [ "$count" = 1 ]; then ' +
      readVersion(step.runtime, {
        bound: DEFAULT_BUSY_BOUND,
        database: '"$dir/maia.sqlite"',
        variable: "marked",
      }) +
      `; if [ "$marked_busy" = 1 ]; then rm -f "$draft"; ${refuse("restorePointBusy")}; fi` +
      `; [ -z "$marked" ] || printf 'version=%s\\n' "$marked" >> "$draft"; fi`,
    `printf 'release=%s\\nto=%s\\nstate=%s\\n' ${shellQuote(step.from)} ${shellQuote(step.to)} "$sd" >> "$draft"`,
    ...listBackups('"$sd"'),
    `printf 'end\\n' >> "$draft"`,
    'mv -- "$draft" "$marker"',
  ].join("\n");

/**
 * Reads, without changing anything, whether going back to `release` needs the
 * migration backup the switch away from it left: `restore=none` when the
 * database is not above the restore point's schema, else `restore=unsafe`
 * with `reason=migrated` and, when one exists, the `backup=` to restore.
 */
export const renderLocalCheckDatabaseScript = (
  step: LocalRestoreStep & { readonly release: string },
): string =>
  [
    ...localPrologue(step),
    MARKER_COMPLETE,
    requireSwitchFrom(step.release),
    ...findStateDirectory("printf 'restore=none\\n'", LOCAL_DATABASE),
    ...compareVersions(step.runtime, "-le"),
    ...pickBackup(),
    MIGRATED,
  ].join("\n");

/**
 * Puts back the migration backup the switch away from `release` left, as a
 * remote rollback does: the same backup choice, the copy proven before
 * anything moves, the replaced database and its write-ahead files kept in
 * `migration-backups/<kept>`, and an undo of every move until the rename.
 */
export const renderLocalRestoreStateScript = (
  step: LocalRestoreStep & { readonly kept: string; readonly release: string },
): string =>
  [
    ...localPrologue(step),
    `kept=${shellQuote(step.kept)}`,
    MARKER_COMPLETE,
    requireSwitchFrom(step.release),
    ...findStateDirectory(DATABASE_GONE, LOCAL_DATABASE),
    ...compareVersions(step.runtime, "-le"),
    ...pickBackup(),
    ...undoOnExit(),
    ...prepareRestoreCopy(step.runtime),
    ...swapRestoredDatabase(step.runtime),
  ].join("\n");

/**
 * The unit's state as systemd reports it and the user's linger, one `key=value`
 * per line. The script stops when `systemctl show` errors, so the linger line never
 * hides that error.
 */
export const renderServiceStateScript = (unitName: string): string =>
  [
    "set -eu",
    `systemctl --user show -p ActiveState -p LoadState -p MainPID -p NRestarts -p UnitFileState ${shellQuote(unitName)}`,
    'printf \'linger=%s\\n\' "$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null | head -n 1)"',
  ].join("\n");

/** The newest crashes the ledger reports; a loop needs far fewer. */
const MAX_CRASH_LINES = 64;

/**
 * The crash ledger of the unit's profile: one `crash=<epoch second>` line per
 * crash its supervisor recorded since the unit last restarted for a switch.
 * The script skips anything in the file but a number, and a link.
 */
export const renderCrashLedgerScript = (workingDirectory: string): string =>
  [
    "set -eu",
    `ledger=${shellQuote(`${workingDirectory}/${CRASH_LEDGER}`)}`,
    `if [ -f "$ledger" ] && [ ! -L "$ledger" ]; then tail -n ${String(MAX_CRASH_LINES)} "$ledger" | { grep -E '^[0-9]{1,12}$' || true; } | sed 's/^/crash=/'; fi`,
  ].join("\n");

/** Runs the bridge launcher; its standard streams carry the bridge. */
export const renderBridgeScript: (launcherPath: string) => string =
  bridgeScript;

const removeListed = (kind: Kind, ids: readonly string[]): readonly string[] =>
  ids.map((id) => {
    const path = releaseDirectory(kind, id);
    return `if [ -L ${path} ]; then ${refuse("symbolicLink")}; elif [ -d ${path} ]; then rm -rf -- ${path}; printf 'removed=%s\\n' ${shellQuote(`${kind}/${id}`)}; fi`;
  });

/** Leftovers of interrupted uploads, which carry Maia's staging prefix. */
const REMOVE_STAGING =
  'for staging in "$root"/versions/.staging-* "$root"/runtime/.staging-*; do if [ -L "$staging" ]; then rm -f -- "$staging"; elif [ -d "$staging" ]; then rm -rf -- "$staging"; fi; done';

/**
 * Removes releases and runtimes the final manifest drops, and leftovers of
 * interrupted uploads, then writes that manifest; nothing else in the root.
 * Until it ends, the manifest still lists what it removes.
 */
export const renderPruneScript = (
  step: LockedStep & { readonly plan: InstallPlan },
): string =>
  [
    ...lockedPrologue(step),
    ...removeListed("versions", step.plan.prune.releases),
    ...removeListed("runtime", step.plan.prune.runtimes),
    REMOVE_STAGING,
    ...writeManifest(step.plan.manifest),
  ].join("\n");

/**
 * Stops the unit (also one still loaded from this path after its file went)
 * and goes on when systemd itself reports it inactive or failed, never otherwise; a user
 * manager that does not answer stops the uninstall before anything goes.
 */
const removeUnitFile = (
  nameVariable: string,
  pathVariable: string,
): readonly string[] => {
  const name = `"$${nameVariable}"`;
  const path = `"$${pathVariable}"`;
  return [
    `if [ -e ${path} ]; then systemctl --user disable --now ${name} 2>&1 || true`,
    `elif [ "$(systemctl --user show -p FragmentPath --value ${name} 2>/dev/null)" = ${path} ]; then systemctl --user stop ${name} 2>&1 || true; fi`,
    `active=$(systemctl --user show -p ActiveState --value ${name} 2>/dev/null) || ${refuse("systemdUnavailable")}`,
    `case "$active" in inactive|failed) ;; *) ${refuse("unitNotStopped")} ;; esac`,
    `if [ -e ${path} ]; then`,
    `  rm -f ${path}`,
    `  ${RELOAD_UNITS}`,
    `  systemctl --user reset-failed ${name} 2>/dev/null || true`,
    `  printf 'removed=%s\\n' ${path}`,
    "fi",
  ];
};

/** The Node unit goes first, so the Node stops before the helpers it may still talk to. */
const removeUnits = (service: ServiceLocation): readonly string[] => [
  ...unitLocation(service),
  "holds_lock",
  ...removeUnitFile("unit", "unit_path"),
  ...removeUnitFile("helper", "helper_path"),
];

const removeProfile = (service: ServiceLocation): readonly string[] => {
  const directory = shellQuote(service.workingDirectory);
  return [
    `no_link "$root/profiles" ${directory}`,
    `if [ -d ${directory} ]; then rm -rf -- ${directory}; printf 'removed=%s\\n' ${directory}; fi`,
    'rmdir "$root/profiles" 2>/dev/null || true',
    'rm -f "$root/install.json"',
  ];
};

/**
 * The manifest that stays with the kept state: no active release and no
 * releases, the same profile, unit and root ownership.
 */
const keepManifest = (manifest: InstallManifest): readonly string[] =>
  writeManifest({
    createdRoot: manifest.createdRoot,
    profile: manifest.profile,
    releases: [],
    schema: manifest.schema,
    unit: manifest.unit,
  });

/** What Maia itself creates in a root; any other entry is the host's. */
export const MAIA_ROOT_ENTRIES: readonly string[] = [
  CURRENT_LINK,
  "install.json",
  "profiles",
  "runtime",
  "versions",
];

/**
 * What stays in the root: Maia's own entries by name, and the number of every
 * other entry, whatever its name holds (spaces, dots, a line break).
 */
const listRemaining: readonly string[] = [
  'if [ -d "$root" ]; then',
  "  kept=''; other=0",
  '  for entry in "$root"/* "$root"/.[!.]* "$root"/..?*; do',
  '    [ -e "$entry" ] || [ -L "$entry" ] || continue',
  "    name=${entry##*/}",
  `    case "$name" in ${MAIA_ROOT_ENTRIES.join("|")}) kept="$kept $name" ;; *) other=$((other + 1)) ;; esac`,
  "  done",
  `  printf 'remaining=%s\\nother=%s\\n' "$kept" "$other"`,
  "fi",
];

const removeRoot = (manifest: InstallManifest): readonly string[] => [
  ...(manifest.createdRoot
    ? [`if rmdir "$root" 2>/dev/null; then printf 'removed=%s\\n' "$root"; fi`]
    : []),
  ...listRemaining,
];

/**
 * Stops and removes the unit, then removes what the manifest lists and
 * upload leftovers. The profile's state (the Node database and anything
 * signed in on this Node) stays with a manifest that records it, unless the
 * caller purges; the root goes when Maia created it and nothing else remains
 * in it.
 */
export const renderUninstallScript = (
  step: LockedStep & {
    readonly location: ServiceLocation;
    readonly manifest: InstallManifest;
    readonly purge: boolean;
  },
): string =>
  [
    ...lockedPrologue(step),
    `no_link ${shellQuote(step.location.workingDirectory)}`,
    ...removeUnits(step.location),
    ...removeListed(
      "versions",
      step.manifest.releases.map((release) => release.id),
    ),
    ...removeListed("runtime", [
      ...new Set(step.manifest.releases.map((release) => release.runtime)),
    ]),
    REMOVE_STAGING,
    `rm -f ${shellQuote(step.location.launcherPath)}`,
    `rm -f ${CURRENT}`,
    'rm -rf -- "$root/run"',
    'rmdir "$root/versions" "$root/runtime" 2>/dev/null || true',
    ...(step.purge
      ? removeProfile(step.location)
      : keepManifest(step.manifest)),
    RELEASE_LOCK,
    ...removeRoot(step.manifest),
  ].join("\n");
