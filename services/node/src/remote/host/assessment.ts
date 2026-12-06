import { SCOPED_LANDLOCK_ABI } from "../../runtime/process/resource/index.js";
import {
  installedRuntimeDirectory,
  sandboxSocketBytes,
  UNIX_SOCKET_PATH_BYTES,
} from "../../runtime/session-temporary/index.js";

import type { HostFacts } from "./facts.js";
import { type InstallManifest, readInstallManifest } from "./manifest.js";
import { isPlainAbsolutePath, unitNameFor } from "./quote.js";

/** The Node's Unix-domain socket bound, as the profile locator enforces it. */
const MAX_SOCKET_PATH_BYTES = 100;
const MINIMUM_KERNEL_MAJOR = 6;
const MINIMUM_KERNEL_MINOR = 12;
const MINIMUM_SYSTEMD = 254;
const CGROUP2_MAGIC = "63677270";
const REQUIRED_CONTROLLERS = ["cpu", "memory", "pids"] as const;
const SUPPORTED_SYSTEMD_STATES = new Set(["degraded", "running"]);

export type BlockerCode =
  | "cgroup_delegation_unavailable"
  | "cgroup_v2_unavailable"
  | "cgroupfs_outside_sys"
  | "disk_space_low"
  | "kernel_too_old"
  | "landlock_unavailable"
  | "linger_disabled"
  | "manifest_inconsistent"
  | "manifest_invalid"
  | "profile_mismatch"
  | "request_invalid"
  | "root_foreign"
  | "root_invalid"
  | "root_too_long"
  | "systemd_too_old"
  | "systemd_user_unavailable"
  | "too_many_releases"
  | "tools_missing"
  | "unit_foreign"
  | "unsupported_architecture"
  | "unsupported_os";

/** A reason the host cannot run a contained Node; Maia changes none of them. */
export type Blocker = {
  readonly code: BlockerCode;
  readonly message: string;
  readonly remedy?: string;
};

const blocker = (
  code: BlockerCode,
  message: string,
  remedy?: string,
): Blocker => ({ code, message, ...(remedy === undefined ? {} : { remedy }) });

const when = (failed: boolean, item: Blocker): readonly Blocker[] =>
  failed ? [item] : [];

/**
 * An `install.json` that exists but does not decode. Install, probe, rollback
 * and uninstall all say this: a backup first, else a new root under a new
 * profile, because the old unit holds its profile name until you remove the unit.
 */
export const unreadableManifest = (
  root: string,
): { readonly message: string; readonly remedy: string } => ({
  message: `${root}/install.json does not decode; Maia will not guess what it installed.`,
  remedy:
    "Restore install.json from a backup you have checked. Otherwise install into another --root with another --profile, then stop and remove the old unit and root yourself.",
});

const kernelAtLeast = (kernel: string): boolean => {
  const match = /^(\d+)\.(\d+)/u.exec(kernel);
  const major = Number(match?.[1] ?? "0");
  const minor = Number(match?.[2] ?? "0");
  return (
    major > MINIMUM_KERNEL_MAJOR ||
    (major === MINIMUM_KERNEL_MAJOR && minor >= MINIMUM_KERNEL_MINOR)
  );
};

const platformBlockers = (facts: HostFacts): readonly Blocker[] =>
  facts.os === "Linux"
    ? when(
        facts.arch !== "x86_64",
        blocker(
          "unsupported_architecture",
          `The Linux process host targets x86_64; this host is ${facts.arch}.`,
        ),
      )
    : [
        blocker(
          "unsupported_os",
          `Remote install supports Linux hosts; this host runs ${facts.os}.`,
          facts.os === "Darwin"
            ? "A macOS Node updates through its launchd service instead: 'maia-node service install --updater --profile <profile>', then 'maia node update check'."
            : undefined,
        ),
      ];

const landlockMissing = (facts: HostFacts): boolean =>
  facts.landlockAbi === undefined
    ? facts.landlockLsm !== "yes"
    : facts.landlockAbi < SCOPED_LANDLOCK_ABI;

const describeLandlock = (facts: HostFacts): string =>
  facts.landlockAbi === undefined
    ? "no active Landlock"
    : `ABI ${String(facts.landlockAbi)}`;

const landlockBlockers = (facts: HostFacts): readonly Blocker[] =>
  kernelAtLeast(facts.kernel)
    ? when(
        landlockMissing(facts),
        blocker(
          "landlock_unavailable",
          `Hard containment needs Landlock ABI ${String(SCOPED_LANDLOCK_ABI)} or later; this host reports ${describeLandlock(facts)}.`,
          "Enable the Landlock LSM (lsm=...,landlock on the kernel command line).",
        ),
      )
    : [
        blocker(
          "kernel_too_old",
          `Hard containment needs Linux 6.12 or later for Landlock signal scoping; this host runs ${facts.kernel}.`,
          "Upgrade the kernel to 6.12 or later. Maia shows the leading version digits; run `uname -r` on the host for the full release.",
        ),
      ];

const delegationMissing = (facts: HostFacts): boolean =>
  facts.delegatedControllers === undefined ||
  REQUIRED_CONTROLLERS.some(
    (controller) => !facts.delegatedControllers?.includes(controller),
  ) ||
  facts.delegatedOwner !== facts.uid;

const cgroupBlockers = (facts: HostFacts): readonly Blocker[] => [
  ...when(
    facts.cgroupMagic !== CGROUP2_MAGIC,
    blocker(
      "cgroup_v2_unavailable",
      "Hard containment needs the unified cgroup v2 hierarchy at /sys/fs/cgroup.",
    ),
  ),
  ...when(
    facts.cgroupOutsideSys !== "",
    blocker(
      "cgroupfs_outside_sys",
      `The host also mounts cgroup2 at ${facts.cgroupOutsideSys}; the process host refuses to launch there.`,
    ),
  ),
  ...when(
    delegationMissing(facts),
    blocker(
      "cgroup_delegation_unavailable",
      "The user manager of the remote user has no delegated cpu, memory and pids controllers.",
      "An administrator delegates cpu, memory and pids to user managers (systemd user@.service Delegate=); Maia leaves it as it is.",
    ),
  ),
];

const systemdBlockers = (facts: HostFacts): readonly Blocker[] => [
  ...when(
    (facts.systemdVersion ?? 0) < MINIMUM_SYSTEMD,
    blocker(
      "systemd_too_old",
      `The service needs systemd ${String(MINIMUM_SYSTEMD)} or later for DelegateSubgroup; this host reports ${String(facts.systemdVersion ?? "none")}.`,
    ),
  ),
  ...when(
    !SUPPORTED_SYSTEMD_STATES.has(facts.systemdUser),
    blocker(
      "systemd_user_unavailable",
      `No systemd user manager answers for the remote user (state: ${facts.systemdUser || "none"}).`,
    ),
  ),
];

const sessionBlockers = (facts: HostFacts): readonly Blocker[] => [
  ...when(
    facts.linger !== "yes",
    blocker(
      "linger_disabled",
      "Lingering is off for the remote user, so the user service would stop with the last SSH session.",
      `An administrator runs: sudo loginctl enable-linger ${String(facts.uid)}`,
    ),
  ),
  ...when(
    facts.missingTools.length > 0,
    blocker(
      "tools_missing",
      `The host lacks: ${facts.missingTools.join(", ")}.`,
    ),
  ),
];

const socketPathBytes = (root: string): number =>
  Buffer.byteLength(`${installedRuntimeDirectory(root)}/control.sock`);

const rootUsable = (facts: HostFacts): boolean =>
  isPlainAbsolutePath(facts.root) &&
  facts.root.startsWith(`${facts.home}/`) &&
  socketPathBytes(facts.root) <= MAX_SOCKET_PATH_BYTES;

/**
 * The root must be a plain directory inside the remote home that is absent,
 * empty or Maia's own; install, rollback and uninstall all require it.
 */
export const assessRoot = (facts: HostFacts): readonly Blocker[] =>
  rootUsable(facts)
    ? when(
        facts.rootState === "foreign" || facts.rootState === "symlink",
        blocker(
          "root_foreign",
          `${facts.root} exists and holds no Maia install.`,
          facts.root === `${facts.home}/.maia`
            ? "The default root ~/.maia also holds Maia's own account data. Pass another --root, for example ~/.maia-node."
            : "Choose another --root, or move the existing directory aside yourself.",
        ),
      )
    : [
        blocker(
          "root_invalid",
          `The install root ${facts.root} must be a plain directory inside ${facts.home}, short enough for the Node's socket path.`,
        ),
      ];

/**
 * The `current` link names the release that runs. The manifest follows it a
 * moment later, so an interruption between the two leaves the manifest one
 * switch behind. When the link names another listed release, that release is
 * the active one. The old active release becomes the previous one, unless
 * the link went back to it (a rollback), which leaves no previous release.
 */
const followLink = (
  manifest: InstallManifest,
  linked: string | undefined,
): InstallManifest => {
  if (
    linked === undefined ||
    linked === manifest.active ||
    !manifest.releases.some((release) => release.id === linked)
  ) {
    return manifest;
  }
  const previous = linked === manifest.previous ? undefined : manifest.active;
  return {
    active: linked,
    createdRoot: manifest.createdRoot,
    ...(previous === undefined ? {} : { previous }),
    profile: manifest.profile,
    releases: manifest.releases,
    schema: manifest.schema,
    unit: manifest.unit,
  };
};

/** The install manifest the probe read, when it decodes, as the link says. */
export const currentManifest = (
  facts: HostFacts,
): InstallManifest | undefined => {
  const manifest =
    facts.manifest === undefined
      ? undefined
      : readInstallManifest(facts.manifest);
  return manifest === undefined
    ? undefined
    : followLink(manifest, facts.current);
};

/** The unit path must be free, or hold Maia's unit for this root and profile. */
const unitBlockers = (
  facts: HostFacts,
  profile: string,
): readonly Blocker[] => [
  ...when(
    facts.unit.file === "foreign",
    blocker(
      "unit_foreign",
      `~/.config/systemd/user/${unitNameFor(profile)} exists and Maia does not manage it.`,
    ),
  ),
  ...when(
    facts.unit.file === "maia" &&
      facts.unit.workingDirectory !== `${facts.root}/profiles/${profile}`,
    blocker(
      "unit_foreign",
      `~/.config/systemd/user/${unitNameFor(profile)} serves another Maia root (${facts.unit.workingDirectory ?? "unknown"}); one profile name serves one root.`,
      "Choose another --profile, or uninstall the other root's Node first.",
    ),
  ),
];

const inconsistent = (facts: HostFacts, detail: string): Blocker =>
  blocker(
    "manifest_inconsistent",
    `${facts.root}/install.json ${detail}`,
    "Restore install.json from a backup you have checked, or uninstall and install again.",
  );

/**
 * The ledger must agree with the host before Maia writes anything: it lists
 * the active and the previous release, and the `current` link names a listed
 * one. Otherwise the ledger cannot say which release runs or may run.
 */
const ledgerBlockers = (facts: HostFacts): readonly Blocker[] => {
  const ledger =
    facts.manifest === undefined
      ? undefined
      : readInstallManifest(facts.manifest);
  if (ledger === undefined) return [];
  const listed = ledger.releases.map((release) => release.id);
  const problem = (id: string | undefined, what: string) =>
    when(
      id !== undefined && !listed.includes(id),
      inconsistent(facts, `${what} (it lists ${listed.join(", ")}).`),
    );
  return [
    ...problem(ledger.active, "names an active release it does not list"),
    ...problem(ledger.previous, "names a previous release it does not list"),
    ...problem(
      facts.current,
      `does not list the release the current link names, ${facts.current ?? ""}`,
    ),
  ];
};

const manifestBlockers = (
  facts: HostFacts,
  profile: string,
): readonly Blocker[] => {
  const manifest = currentManifest(facts);
  const unreadable = unreadableManifest(facts.root);
  return [
    ...when(
      facts.rootState === "maia" && manifest === undefined,
      blocker("manifest_invalid", unreadable.message, unreadable.remedy),
    ),
    ...when(
      manifest !== undefined && manifest.profile !== profile,
      blocker(
        "profile_mismatch",
        `${facts.root} holds another profile; one root serves one profile.`,
      ),
    ),
    ...ledgerBlockers(facts),
    ...unitBlockers(facts, profile),
  ];
};

const linuxBlockers = (facts: HostFacts): readonly Blocker[] =>
  facts.os === "Linux"
    ? [
        ...landlockBlockers(facts),
        ...cgroupBlockers(facts),
        ...systemdBlockers(facts),
        ...sessionBlockers(facts),
      ]
    : [];

/**
 * Every artifact-independent reason the host cannot run a contained Node.
 * An empty list means the host qualifies; it never means "probably".
 */
export const assessHost = (
  facts: HostFacts,
  profile: string,
): readonly Blocker[] => [
  ...platformBlockers(facts),
  ...linuxBlockers(facts),
  ...assessRoot(facts),
  ...manifestBlockers(facts, profile),
];

/**
 * A new install needs a root short enough for a coding Claude Session's
 * sandbox sockets, or every such Session would fail at its start. A new
 * install faces this check; a root that already runs stays manageable for
 * readiness checks, upgrades, rollback and uninstall.
 */
export const assessSessionSocketRoom = (
  facts: HostFacts,
): readonly Blocker[] => {
  const bytes = sandboxSocketBytes({
    runtimeDirectory: installedRuntimeDirectory(facts.root),
    sessionId: "session_0",
  });
  return bytes <= UNIX_SOCKET_PATH_BYTES
    ? []
    : [
        blocker(
          "root_too_long",
          `The install root ${facts.root} is too long: a coding Claude Code Session's sandbox sockets would need ${String(bytes)} bytes, over the ${String(UNIX_SOCKET_PATH_BYTES)}-byte Unix limit.`,
          "Choose a shorter --root, for example the default ~/.maia.",
        ),
      ];
};
