import { isPlainAbsolutePath, UNIT_NAME_PATTERN } from "./quote.js";

/**
 * Checks for the free-text facts a probe prints. A fact that fits no shape
 * Maia knows becomes `NOT_SHOWN`; the printed text never reaches a blocker,
 * a preview, a stored plan or a job record. Where a fact has a closed form
 * (a name from a list, digits), the check extracts that form, because a
 * token charset would still let `sk-live-...` through.
 */
export const NOT_SHOWN = "<not shown>";

/** The tools the probe looks for; a missing tool shows by a name from this list. */
export const PROBE_TOOLS: readonly string[] = [
  "base64",
  "sha256sum",
  "mkdir",
  "mv",
  "rm",
  "rmdir",
  "cat",
  "chmod",
  "cmp",
  "cut",
  "grep",
  "head",
  "ls",
  "tar",
  "tr",
  "systemctl",
];

const OS_NAMES = new Set([
  "Darwin",
  "FreeBSD",
  "Linux",
  "NetBSD",
  "OpenBSD",
  "SunOS",
  "unknown",
]);

const ARCHITECTURES = new Set([
  "aarch64",
  "amd64",
  "arm64",
  "armv6l",
  "armv7l",
  "armv8l",
  "i386",
  "i686",
  "loongarch64",
  "mips",
  "mips64",
  "ppc64",
  "ppc64le",
  "riscv64",
  "s390x",
  "unknown",
  "x86_64",
]);

/** What `systemctl --user is-system-running` prints. */
const SYSTEMD_STATES = new Set([
  "",
  "degraded",
  "initializing",
  "maintenance",
  "offline",
  "running",
  "starting",
  "stopping",
  "unknown",
]);

const LINGER_STATES = new Set(["", "no", "unknown", "yes"]);

const KERNEL_RELEASE = /^\d{1,4}\.\d{1,4}(?:\.\d{1,5})?/u;

/** A name from `PRETTY_NAME` that Maia knows, with its numeric version. */
const DISTRIBUTION =
  /^(?:Alpine Linux|AlmaLinux|Amazon Linux|Arch Linux|CentOS Linux|CentOS Stream|Debian GNU\/Linux|Fedora Linux|Kali GNU\/Linux|Linux Mint|NixOS|openSUSE Leap|openSUSE Tumbleweed|Oracle Linux Server|Raspbian GNU\/Linux|Red Hat Enterprise Linux|Rocky Linux|SUSE Linux Enterprise Server|Ubuntu)(?: v?\d{1,4}(?:\.\d{1,4}){0,2})?/u;

/** The default name pattern of shadow-utils. */
const USER_NAME = /^[a-z_][a-z0-9_-]{0,31}$/u;

const oneOf = (names: ReadonlySet<string>, value: string): string =>
  names.has(value) ? value : NOT_SHOWN;

export const osName = (value: string): string => oneOf(OS_NAMES, value);

export const architecture = (value: string): string =>
  oneOf(ARCHITECTURES, value);

export const systemdState = (value: string): string =>
  oneOf(SYSTEMD_STATES, value);

export const lingerState = (value: string): string =>
  oneOf(LINGER_STATES, value);

/** The leading `major.minor[.patch]`; a distribution's suffix never shows. */
export const kernelRelease = (value: string): string =>
  value === "unknown" ? value : (KERNEL_RELEASE.exec(value)?.[0] ?? NOT_SHOWN);

/** A known distribution name and version; anything else reads as unknown. */
export const distribution = (value: string): string =>
  DISTRIBUTION.exec(value)?.[0] ?? "";

export const userName = (value: string): string =>
  USER_NAME.test(value) ? value : NOT_SHOWN;

export const unitName = (value: string): string =>
  value === "" || UNIT_NAME_PATTERN.test(value) ? value : NOT_SHOWN;

/** A plain absolute path; empty stays empty (no such mount). */
export const optionalPath = (value: string): string =>
  value === "" || isPlainAbsolutePath(value) ? value : NOT_SHOWN;

export const plainPath = (value: string): string =>
  isPlainAbsolutePath(value) ? value : NOT_SHOWN;

/** Tools from the probe's own list; any other word reads as a missing, unnamed tool. */
export const missingTools = (words: readonly string[]): readonly string[] => [
  ...new Set(
    words.map((word) => (PROBE_TOOLS.includes(word) ? word : NOT_SHOWN)),
  ),
];
