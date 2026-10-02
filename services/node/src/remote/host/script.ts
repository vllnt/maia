import { MANAGED_HEADER } from "./facts.js";
import {
  type InstalledRelease,
  type InstallManifest,
  writeInstallManifest,
} from "./manifest.js";
import {
  AGENT_DIRECTORY,
  type AgentPackage,
  BUNDLE_FILE,
  CHECKSUM_FILE,
  checksumLines,
  type InstallPlan,
  type PlannedFile,
  RUNTIME_FILE,
  type ServiceDefinition,
  type ServiceLocation,
} from "./plan.js";
import {
  isPlainAbsolutePath,
  PATH_SEGMENT_PATTERN,
  RELEASE_ID_PATTERN,
  shellQuote,
} from "./quote.js";
import { renderLauncher, renderUnit } from "./unit.js";

/** Exit status of a remote script that refused to continue. */
export const REMOTE_REFUSAL_EXIT = 65;

const LOCK = ".install-lock";
const HEREDOC_DELIMITER = "MAIA_REMOTE_EOF";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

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
    `fail() { printf 'maia-remote: %s\\n' "$*" >&2; exit ${String(REMOTE_REFUSAL_EXIT)}; }`,
    `digest() { sha256sum "$1" | cut -d ' ' -f 1; }`,
    `no_link() { for path; do [ ! -L "$path" ] || fail "$path is a symbolic link."; done; }`,
  ];
};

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

const lockLines = (nonce: string): readonly string[] => {
  if (!/^[a-f0-9]{32}$/u.test(nonce)) {
    throw new TypeError("Invalid lock nonce.");
  }
  return [`lock="$root/${LOCK}"`, `nonce=${shellQuote(nonce)}`];
};

const RELEASE_LOCK =
  'if [ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$nonce" ]; then rm -f "$lock/owner"; rmdir "$lock"; fi';

/**
 * Creates the root when missing and takes the install lock. The lock
 * directory holds the caller's nonce, and the release step checks it.
 */
export const renderLockScript = (root: string, nonce: string): string =>
  [
    ...prologue(root),
    ...lockLines(nonce),
    '[ ! -L "$root" ] || fail "$root is a symbolic link."',
    'if [ -e "$root" ] && [ ! -f "$root/install.json" ] && [ -n "$(ls -A "$root" 2>/dev/null)" ]; then fail "$root holds files a Maia install did not create."; fi',
    'mkdir -p "$root"',
    'chmod 700 "$root"',
    'mkdir "$lock" 2>/dev/null || fail "Another install holds $lock; remove it if no install is running."',
    'printf %s "$nonce" > "$lock/owner"',
    'no_link "$root/versions" "$root/runtime" "$root/profiles" "$root/run"',
    'mkdir -p "$root/versions" "$root/runtime"',
  ].join("\n");

/** Releases the lock when it still holds this caller's nonce. */
export const renderUnlockScript = (root: string, nonce: string): string =>
  [...prologue(root), ...lockLines(nonce), RELEASE_LOCK].join("\n");

const releaseDirectory = (kind: Kind, id: string, prefix = ""): string => {
  if (!RELEASE_ID_PATTERN.test(id)) throw new TypeError("Invalid release id.");
  return `"$root"/${kind}/${prefix}${id}`;
};

const stagingDirectory = (kind: Kind, id: string): string =>
  releaseDirectory(kind, id, ".staging-");

/**
 * Receives one file on standard input into the staging directory and moves
 * it into place after its SHA-256 matches the plan.
 */
export const renderUploadScript = (input: {
  readonly file: PlannedFile;
  readonly id: string;
  readonly kind: Kind;
  readonly root: string;
}): string => {
  if (
    !PATH_SEGMENT_PATTERN.test(input.file.name) ||
    !SHA256_PATTERN.test(input.file.sha256)
  ) {
    throw new TypeError("The planned file is invalid.");
  }
  const staging = stagingDirectory(input.kind, input.id);
  const target = `${staging}/${shellQuote(input.file.name)}`;
  return [
    ...prologue(input.root),
    `[ -d "$root/${LOCK}" ] || fail "The install lock is missing."`,
    `no_link "$root"/${input.kind} ${staging}`,
    `mkdir -p ${staging}`,
    `rm -f ${target}.partial`,
    `cat > ${target}.partial`,
    `if [ "$(digest ${target}.partial)" != ${shellQuote(input.file.sha256)} ]; then rm -f ${target}.partial; fail ${shellQuote(`The uploaded ${input.file.name} does not match its SHA-256.`)}; fi`,
    `chmod ${input.file.mode} ${target}.partial`,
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

/**
 * Receives a tar of the managed worker package on standard input, unpacks
 * it into the staging release and checks every file against the plan.
 */
export const renderPackageUploadScript = (input: {
  readonly agent: AgentPackage;
  readonly id: string;
  readonly root: string;
}): string => {
  requirePlainFiles(input.agent.files);
  const staging = stagingDirectory("versions", input.id);
  const target = `${staging}/${AGENT_DIRECTORY}`;
  return [
    ...prologue(input.root),
    `[ -d "$root/${LOCK}" ] || fail "The install lock is missing."`,
    `no_link "$root"/versions ${staging} ${staging}/node_modules ${staging}/node_modules/@maiaos`,
    `rm -rf -- ${target}`,
    `mkdir -p ${target}`,
    `tar -xf - -C ${target} --no-same-owner`,
    ...writeFile(`${target}.sums`, checksumLines(input.agent.files)),
    `(cd ${target} && sha256sum -c --quiet ../agent.sums >&2) || fail "The uploaded @maiaos/agent package does not match its SHA-256 sums."`,
    `rm -f ${target}.sums`,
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

const placeStaging = (input: CommitInput): readonly string[] => {
  const staging = stagingDirectory(input.kind, input.id);
  return [
    `if [ ! -d ${releaseDirectory(input.kind, input.id)} ]; then`,
    `[ -d ${staging} ] || fail ${shellQuote(`Nothing arrived for ${input.id}.`)}`,
    ...input.arrange,
    ...writeFile(`${staging}/${CHECKSUM_FILE}`, input.checksums),
    `chmod 700 ${staging}`,
    `mv ${staging} ${releaseDirectory(input.kind, input.id)}`,
    "fi",
  ];
};

/** The directory's SHA256SUMS must equal the plan's, and every file must match it. */
const verifyPlaced = (input: CommitInput): readonly string[] => {
  const final = releaseDirectory(input.kind, input.id);
  return [
    `no_link ${final} ${final}/${CHECKSUM_FILE}`,
    ...hereDocument(
      `cmp -s - ${final}/${CHECKSUM_FILE} << || fail ${shellQuote(`${input.id} holds different SHA256SUMS than the plan.`)}`,
      input.checksums,
    ),
    `(cd ${final} && sha256sum -c --quiet ${CHECKSUM_FILE} >&2) || fail ${shellQuote(`A file of ${input.id} does not match its SHA-256.`)}`,
  ];
};

const releaseCommit = (plan: InstallPlan): CommitInput => {
  requirePlainFiles(
    plan.release.files.map((file) => ({
      path: file.name,
      sha256: file.sha256,
    })),
  );
  return {
    arrange: [],
    checksums: checksumLines([
      ...plan.release.files.map((file) => ({
        path: file.name,
        sha256: file.sha256,
      })),
      ...plan.release.agent.files.map((file) => ({
        path: `${AGENT_DIRECTORY}/${file.path}`,
        sha256: file.sha256,
      })),
    ]),
    id: plan.release.id,
    kind: "versions",
  };
};

const runtimeCommit = (plan: InstallPlan): CommitInput => {
  const staging = stagingDirectory("runtime", plan.runtime.id);
  return {
    arrange: [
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

/**
 * Moves verified staging directories into place (or re-verifies the ones
 * already there) and proves the pinned runtime runs the bundle.
 */
export const renderCommitScript = (plan: InstallPlan): string =>
  [
    ...prologue(plan.root),
    `[ -d "$root/${LOCK}" ] || fail "The install lock is missing."`,
    ...[releaseCommit(plan), runtimeCommit(plan)].flatMap((input) => [
      ...placeStaging(input),
      ...verifyPlaced(input),
    ]),
    `version=$(${shellQuote(`${plan.runtime.directory}/bin/${RUNTIME_FILE}`)} ${shellQuote(`${plan.release.directory}/${BUNDLE_FILE}`)} --json version) || fail "The pinned runtime cannot run the bundle."`,
    `printf 'version=%s\\n' "$version"`,
  ].join("\n");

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
      `{ [ -d ${directory} ] && [ ! -L ${directory} ] && (cd ${directory} && sha256sum -c --quiet ${CHECKSUM_FILE} >&2); } || fail ${shellQuote(`A file of ${release.id} is missing or changed.`)}`,
  );

const writeLauncher = (service: ServiceDefinition): readonly string[] => [
  `no_link "$root/profiles" ${shellQuote(service.workingDirectory)} ${shellQuote(`${service.workingDirectory}/state`)} "$root/run"`,
  `mkdir -p ${shellQuote(`${service.workingDirectory}/state`)} "$root/run"`,
  `chmod 700 ${shellQuote(service.workingDirectory)} "$root/run"`,
  `launcher=${shellQuote(service.launcherPath)}`,
  ...writeFile('"$launcher.maia-new"', renderLauncher(service)),
  'chmod 700 "$launcher.maia-new"',
  'mv -f "$launcher.maia-new" "$launcher"',
];

const unitLocation = (service: ServiceLocation): readonly string[] => [
  `unit_dir=${shellQuote(service.unitPath.slice(0, service.unitPath.lastIndexOf("/")))}`,
  `unit=${shellQuote(service.unitName)}`,
  'unit_path="$unit_dir/$unit"',
  'if [ -L "$unit_path" ]; then fail "$unit_path is a symbolic link."; fi',
  `if [ -e "$unit_path" ] && ! head -n 1 "$unit_path" | grep -qxF ${shellQuote(MANAGED_HEADER)}; then fail "$unit_path has no Maia header."; fi`,
];

const writeUnit = (
  service: ServiceDefinition,
  description: string,
): readonly string[] => [
  ...unitLocation(service),
  'mkdir -p "$unit_dir"',
  ...writeFile('"$unit_dir/.$unit.maia-new"', renderUnit(service, description)),
  'if cmp -s "$unit_dir/.$unit.maia-new" "$unit_path"; then changed=0; rm -f "$unit_dir/.$unit.maia-new"; else changed=1; mv -f "$unit_dir/.$unit.maia-new" "$unit_path"; fi',
];

const START_SERVICE = [
  'if [ "$changed" = 1 ]; then systemctl --user daemon-reload; fi',
  'systemctl --user is-enabled --quiet "$unit" 2>/dev/null || systemctl --user enable "$unit" 2>&1',
  'if [ "$changed" = 1 ] || ! systemctl --user is-active --quiet "$unit"; then systemctl --user restart "$unit"; restarted=1; else restarted=0; fi',
  `printf 'changed=%s\\nrestarted=%s\\n' "$changed" "$restarted"`,
];

/**
 * Points the service at one release: launcher, unit, manifest, then systemd.
 * It restarts the unit when the unit changed or is not running, so a second
 * run with the same release changes nothing.
 */
export const renderActivateScript = (input: {
  readonly description: string;
  readonly manifest: InstallManifest;
  readonly root: string;
  readonly service: ServiceDefinition;
}): string =>
  [
    ...prologue(input.root),
    ...verifyInstalled(activeRelease(input.manifest)),
    ...writeLauncher(input.service),
    ...writeUnit(input.service, input.description),
    ...writeFile(
      '"$root/install.json.maia-new"',
      `${writeInstallManifest(input.manifest)}\n`,
    ),
    'mv -f "$root/install.json.maia-new" "$root/install.json"',
    ...START_SERVICE,
  ].join("\n");

/** The unit's state as systemd reports it, one `key=value` per line. */
export const renderServiceStateScript = (unitName: string): string =>
  [
    "set -u",
    `systemctl --user show -p ActiveState -p SubState -p MainPID -p NRestarts ${shellQuote(unitName)}`,
  ].join("\n");

/** The service journal's last lines, for a failed readiness; it changes nothing. */
export const renderJournalScript = (unitName: string): string =>
  [
    "set -u",
    `journalctl --user -u ${shellQuote(unitName)} -n 20 --no-pager -o cat 2>&1 || true`,
  ].join("\n");

/** Runs the bridge launcher; its standard streams carry the bridge. */
export const renderBridgeScript = (launcherPath: string): string => {
  if (!isPlainAbsolutePath(launcherPath)) {
    throw new TypeError("The launcher path is not a plain absolute path.");
  }
  return `exec ${shellQuote(launcherPath)}`;
};

const removeListed = (kind: Kind, ids: readonly string[]): readonly string[] =>
  ids.map((id) => {
    const path = releaseDirectory(kind, id);
    return `if [ -L ${path} ]; then fail ${shellQuote(`${kind}/${id} is a symbolic link.`)}; elif [ -d ${path} ]; then rm -rf -- ${path}; printf 'removed=%s\\n' ${shellQuote(`${kind}/${id}`)}; fi`;
  });

/**
 * Removes releases and runtimes the manifest no longer lists, and leftovers
 * of interrupted uploads; nothing else in the root.
 */
export const renderPruneScript = (plan: InstallPlan): string =>
  [
    ...prologue(plan.root),
    ...removeListed("versions", plan.prune.releases),
    ...removeListed("runtime", plan.prune.runtimes),
    `rm -rf -- ${stagingDirectory("versions", plan.release.id)} ${stagingDirectory("runtime", plan.runtime.id)}`,
  ].join("\n");

const removeUnit = (service: ServiceLocation): readonly string[] => [
  ...unitLocation(service),
  'if [ -e "$unit_path" ]; then',
  '  systemctl --user disable --now "$unit" 2>&1 || true',
  '  rm -f "$unit_path"',
  "  systemctl --user daemon-reload",
  '  systemctl --user reset-failed "$unit" 2>/dev/null || true',
  `  printf 'removed=%s\\n' "$unit_path"`,
  "fi",
];

const removeProfile = (service: ServiceLocation): readonly string[] => {
  const directory = shellQuote(service.workingDirectory);
  return [
    'rm -f "$root/install.json"',
    `if [ -L ${directory} ]; then fail "The profile directory is a symbolic link."; fi`,
    `if [ -d ${directory} ]; then rm -rf -- ${directory}; printf 'removed=%s\\n' ${directory}; fi`,
    'rmdir "$root/profiles" 2>/dev/null || true',
  ];
};

/**
 * The manifest that stays with the kept state: no active release and no
 * releases, the same profile, unit and root ownership.
 */
const keepManifest = (manifest: InstallManifest): readonly string[] => [
  ...writeFile(
    '"$root/install.json.maia-new"',
    `${writeInstallManifest({
      createdRoot: manifest.createdRoot,
      profile: manifest.profile,
      releases: [],
      schema: manifest.schema,
      unit: manifest.unit,
    })}\n`,
  ),
  'mv -f "$root/install.json.maia-new" "$root/install.json"',
];

const removeRoot = (manifest: InstallManifest): readonly string[] => [
  ...(manifest.createdRoot
    ? [`if rmdir "$root" 2>/dev/null; then printf 'removed=%s\\n' "$root"; fi`]
    : []),
  `if [ -d "$root" ]; then printf 'remaining=%s\\n' "$(ls -A "$root" | tr '\\n' ' ')"; fi`,
];

/**
 * Stops and removes the unit, then removes what the manifest lists. The
 * profile's state (the Node database and anything signed in on this Node)
 * stays with a manifest that records it, unless the caller purges; the root
 * goes when Maia created it and nothing else remains in it.
 */
export const renderUninstallScript = (input: {
  readonly location: ServiceLocation;
  readonly manifest: InstallManifest;
  readonly nonce: string;
  readonly purge: boolean;
  readonly root: string;
}): string =>
  [
    ...prologue(input.root),
    ...lockLines(input.nonce),
    ...removeUnit(input.location),
    ...removeListed(
      "versions",
      input.manifest.releases.map((release) => release.id),
    ),
    ...removeListed("runtime", [
      ...new Set(input.manifest.releases.map((release) => release.runtime)),
    ]),
    `rm -f ${shellQuote(input.location.launcherPath)}`,
    'rm -rf -- "$root/run"',
    'rmdir "$root/versions" "$root/runtime" 2>/dev/null || true',
    ...(input.purge
      ? removeProfile(input.location)
      : keepManifest(input.manifest)),
    RELEASE_LOCK,
    ...removeRoot(input.manifest),
  ].join("\n");
