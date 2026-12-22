import {
  type ExecutableOverrides,
  type ExecutorFacts,
  parseExecutorFacts,
  renderExecutorProbeLines,
} from "./executors/index.js";
import { readInstallManifest } from "./executors/index.js";
import {
  hasControlCharacter,
  isPlainAbsolutePath,
  PATH_SEGMENT_PATTERN,
  RELEASE_ID_PATTERN,
  RUNTIME_ID_PATTERN,
  shellQuote,
} from "./executors/index.js";
import {
  architecture,
  distribution,
  kernelRelease,
  lingerState,
  missingTools,
  optionalPath,
  osName,
  plainPath,
  PROBE_TOOLS,
  systemdState,
} from "./executors/index.js";

/** The first line of every install file Maia writes outside its root. */
export const MANAGED_HEADER = "# Managed by Maia (maia.remote-install/v1)";

export const PROBE_SCHEMA = "maia.remote-probe/v1";

/** Where the install lives: under the remote home, or an absolute path. */
export type RootSpec =
  | { readonly kind: "absolute"; readonly path: string }
  | { readonly kind: "home"; readonly segments: readonly string[] };

export type RootState = "absent" | "empty" | "foreign" | "maia" | "symlink";
export type UnitFileState = "absent" | "foreign" | "maia";

/** What the probe observed on the host, before any judgement. */
export type HostFacts = {
  readonly arch: string;
  /** The `stat -f` filesystem magic of /sys/fs/cgroup; `63677270` is cgroup2. */
  readonly cgroupMagic: string;
  /** A cgroup2 mount outside /sys, or empty when there is none. */
  readonly cgroupOutsideSys: string;
  /** The directory under `versions/` that the `current` link names. */
  readonly current?: string;
  readonly delegatedControllers?: readonly string[];
  readonly delegatedOwner?: number;
  readonly diskAvailableBytes?: number;
  readonly distro: string;
  /** Where `codex` and `claude` sit and whether each passed the checks. */
  readonly executors: ExecutorFacts;
  readonly home: string;
  readonly kernel: string;
  /** 0 when the kernel answers without Landlock; absent when unknown. */
  readonly landlockAbi?: number;
  readonly landlockLsm: "no" | "unknown" | "yes";
  readonly linger: string;
  /**
   * The raw single-line `install.json`, when it has the form Maia writes.
   * Private to the install's compare-and-set; no output shows it.
   */
  readonly manifest?: string;
  readonly missingTools: readonly string[];
  readonly os: string;
  readonly root: string;
  readonly rootState: RootState;
  readonly runtimes: readonly string[];
  readonly systemdUser: string;
  readonly systemdVersion?: number;
  readonly uid: number;
  readonly unit: {
    readonly file: UnitFileState;
    /**
     * The PATH the Node runs with, which holds the executor directories it
     * pinned: the active release's entry script, or an older unit's own.
     */
    readonly path?: string;
    /** A Maia unit's `WorkingDirectory=`: the root and profile it serves. */
    readonly workingDirectory?: string;
  };
  readonly versions: readonly string[];
};

export type ProbeParseResult =
  | { readonly facts: HostFacts; readonly ok: true }
  | { readonly message: string; readonly ok: false };

const ROOT_STATES: readonly RootState[] = [
  "absent",
  "empty",
  "foreign",
  "maia",
  "symlink",
];
const UNIT_FILE_STATES: readonly UnitFileState[] = [
  "absent",
  "foreign",
  "maia",
];
const MAX_PROBE_LINES = 96;
const MAX_VALUE_LENGTH = 1024;
const MAX_MANIFEST_LENGTH = 16_384;

/** The shell word that names the root on the host. */
export const rootWord = (spec: RootSpec): string =>
  spec.kind === "absolute"
    ? shellQuote(spec.path)
    : `"$HOME"/${shellQuote(spec.segments.join("/"))}`;

/** Reads `~/name/...` or an absolute path; undefined for anything else. */
export const parseRootSpec = (value: string): RootSpec | undefined => {
  const home = value.startsWith("~/");
  if (!home && !value.startsWith("/")) return undefined;
  const segments = value.slice(home ? 2 : 1).split("/");
  if (
    value.length > 256 ||
    !segments.every((segment) => PATH_SEGMENT_PATTERN.test(segment))
  ) {
    return undefined;
  }
  return home
    ? { kind: "home", segments }
    : { kind: "absolute", path: `/${segments.join("/")}` };
};

const LANDLOCK_ABI_QUERY =
  "import ctypes; l = ctypes.CDLL(None, use_errno=True); f = l.syscall; f.restype = ctypes.c_long; f.argtypes = [ctypes.c_long, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32]; r = f(444, None, 0, 1); print(r if r >= 0 else 0)";

const PLATFORM_LINES = [
  "set -u",
  "export LC_ALL=C",
  `p() { printf '%s=%s\\n' "$1" "$2"; }`,
  `p probe ${PROBE_SCHEMA}`,
  'p os "$(uname -s 2>/dev/null || echo unknown)"',
  'p arch "$(uname -m 2>/dev/null || echo unknown)"',
  'p kernel "$(uname -r 2>/dev/null || echo unknown)"',
  "uid=$(id -u)",
  'p uid "$uid"',
  'p home "$HOME"',
  `p distro "$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null | tr -d '"' | head -n 1)"`,
];

const CONTAINMENT_LINES = [
  'p cgroup_magic "$(stat -fc %t /sys/fs/cgroup 2>/dev/null || echo unknown)"',
  `p cgroup_outside_sys "$(awk '{ for (i = 7; i <= NF; i++) if ($i == "-") { if ($(i + 1) == "cgroup2" && $5 !~ /^\\/sys\\//) print $5; break } }' /proc/self/mountinfo 2>/dev/null | head -n 1)"`,
  'manager="/sys/fs/cgroup/user.slice/user-$uid.slice/user@$uid.service"',
  'p delegated_controllers "$(cat "$manager/cgroup.controllers" 2>/dev/null || echo missing)"',
  'p delegated_owner "$(stat -c %u "$manager" 2>/dev/null || echo missing)"',
  "if grep -qw landlock /sys/kernel/security/lsm 2>/dev/null; then p landlock_lsm yes; elif [ -r /sys/kernel/security/lsm ]; then p landlock_lsm no; else p landlock_lsm unknown; fi",
  `p landlock_abi "$(python3 -I -S -B -c ${shellQuote(LANDLOCK_ABI_QUERY)} 2>/dev/null || echo unknown)"`,
];

const SERVICE_LINES = [
  `p systemd_version "$(systemctl --version 2>/dev/null | sed -n '1s/^systemd \\([0-9][0-9]*\\).*/\\1/p')"`,
  'p systemd_user "$(systemctl --user is-system-running 2>/dev/null | head -n 1)"',
  'p linger "$(loginctl show-user "$uid" -p Linger --value 2>/dev/null | head -n 1)"',
  `missing=""; for tool in ${PROBE_TOOLS.join(" ")}; do command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"; done`,
  'p missing_tools "${missing# }"',
];

const unitLines = (unit: string): readonly string[] => [
  `unit=${shellQuote(unit)}`,
  'unit_path="$HOME/.config/systemd/user/$unit"',
  `if [ -L "$unit_path" ]; then p unit_file foreign; elif [ -e "$unit_path" ]; then if head -n 1 "$unit_path" | grep -qxF ${shellQuote(MANAGED_HEADER)}; then p unit_file maia; p unit_working_directory "$(sed -n 's/^WorkingDirectory=//p' "$unit_path" | head -n 1)"; p unit_path_env "$(sed -n 's/^Environment=PATH=//p' "$unit_path" | head -n 1)"; else p unit_file foreign; fi; else p unit_file absent; fi`,
];

const ROOT_LINES = [
  'p root "$root"',
  'd="$root"; while [ ! -d "$d" ]; do d=$(dirname "$d"); done',
  `p disk_available_kib "$(df -Pk "$d" 2>/dev/null | awk 'NR == 2 { print $4 }')"`,
  'if [ -L "$root" ]; then p root_state symlink',
  'elif [ -d "$root" ]; then',
  '  if [ -f "$root/install.json" ] && [ ! -L "$root/install.json" ]; then p root_state maia; p manifest "$(head -c 16384 "$root/install.json" | head -n 1)"; p manifest_lines "$(wc -l < "$root/install.json" | tr -d " ")"',
  '  elif [ -z "$(ls -A "$root" 2>/dev/null)" ]; then p root_state empty',
  "  else p root_state foreign; fi",
  'elif [ -e "$root" ]; then p root_state foreign',
  "else p root_state absent; fi",
  `p versions "$(ls -1 "$root/versions" 2>/dev/null | grep -E '^[A-Za-z0-9][A-Za-z0-9._-]*$' | tr '\\n' ' ')"`,
  `p runtimes "$(ls -1 "$root/runtime" 2>/dev/null | grep -E '^[A-Za-z0-9][A-Za-z0-9._-]*$' | tr '\\n' ' ')"`,
  `p current "$(readlink "$root/current" 2>/dev/null | head -n 1)"`,
  `p launch_path_env "$(sed -n 's/^export PATH=//p' "$root/current/launch" 2>/dev/null | head -n 1)"`,
  "p end 1",
];

/**
 * A POSIX script that creates, changes and starts nothing. It
 * prints `key=value` lines between a schema line and `end=1`, so a truncated
 * answer never parses. The Landlock ABI comes from the kernel itself
 * (`landlock_create_ruleset` with the version flag) when python3 exists.
 */
export const renderProbeScript = (input: {
  readonly executables?: ExecutableOverrides;
  readonly root: RootSpec;
  readonly unit: string;
}): string =>
  [
    ...PLATFORM_LINES,
    ...CONTAINMENT_LINES,
    ...SERVICE_LINES,
    ...unitLines(input.unit),
    ...renderExecutorProbeLines(input.executables ?? {}),
    `root=${rootWord(input.root)}`,
    ...ROOT_LINES,
  ].join("\n");

/** A value holds no terminal control; the manifest line may hold the tab and carriage return JSON allows between tokens. */
const isPlainValue = (key: string, value: string): boolean =>
  !hasControlCharacter(
    key === "manifest" ? value.replaceAll(/[\t\r]/gu, "") : value,
  );

const addLine = (
  values: Map<string, string> | string,
  line: string,
): Map<string, string> | string => {
  if (typeof values === "string") return values;
  const separator = line.indexOf("=");
  if (separator <= 0) return "The probe printed a malformed line.";
  const key = line.slice(0, separator);
  const value = line.slice(separator + 1);
  const limit = key === "manifest" ? MAX_MANIFEST_LENGTH : MAX_VALUE_LENGTH;
  if (values.has(key) || value.length > limit || !isPlainValue(key, value)) {
    return "The probe printed a repeated or invalid value.";
  }
  return values.set(key, value);
};

const readLines = (output: string): ReadonlyMap<string, string> | string => {
  const lines = output.split("\n").filter((line) => line.length > 0);
  return lines.length > MAX_PROBE_LINES
    ? "The probe printed too many lines."
    : lines.reduce<Map<string, string> | string>(addLine, new Map());
};

const words = (value: string | undefined): readonly string[] =>
  (value ?? "").split(" ").filter((word) => word.length > 0);

const integer = (value: string | undefined): number | undefined =>
  value !== undefined && /^\d{1,15}$/u.test(value) ? Number(value) : undefined;

const namesMatching = (
  value: string | undefined,
  pattern: RegExp,
): readonly string[] => words(value).filter((name) => pattern.test(name));

const landlockLsm = (value: string | undefined): HostFacts["landlockLsm"] =>
  value === "yes" || value === "no" ? value : "unknown";

const rootStateOf = (value: string | undefined): RootState | undefined =>
  ROOT_STATES.find((state) => state === value);

const unitFileStateOf = (
  value: string | undefined,
): undefined | UnitFileState =>
  UNIT_FILE_STATES.find((state) => state === value);

const delegatedControllers = (value: string | undefined) =>
  value === undefined || value === "missing"
    ? {}
    : { delegatedControllers: words(value) };

/** The values a host may lack, as optional fields. */
const optionalFacts = (values: ReadonlyMap<string, string>) => {
  const delegatedOwner = integer(values.get("delegated_owner"));
  const kibibytes = integer(values.get("disk_available_kib"));
  const landlockAbi = integer(values.get("landlock_abi"));
  const systemdVersion = integer(values.get("systemd_version"));
  return {
    ...delegatedControllers(values.get("delegated_controllers")),
    ...(delegatedOwner === undefined ? {} : { delegatedOwner }),
    ...(kibibytes === undefined
      ? {}
      : { diskAvailableBytes: kibibytes * 1024 }),
    ...(landlockAbi === undefined ? {} : { landlockAbi }),
    ...(systemdVersion === undefined ? {} : { systemdVersion }),
  };
};

const unquoted = (value: string): string => value.replace(/^'(.*)'$/u, "$1");

/** An older unit holds the PATH itself; a current one leaves it to the entry script. */
const pathOf = (values: ReadonlyMap<string, string>): string | undefined => {
  const unit = values.get("unit_path_env");
  const launch = values.get("launch_path_env");
  if (unit !== undefined && unit !== "") return unit;
  return launch === undefined ? undefined : unquoted(launch);
};

const LINKED_NAME = /^versions\/([\w.-]{1,128})$/u;
const SHOWN_LENGTH = 64;

/**
 * What the `current` link names: the release directory under `versions/`, or,
 * for a target in any other form, its text prefixed so it cannot equal a
 * release ID. The assessment refuses whatever the ledger does not list.
 */
const currentFact = (values: ReadonlyMap<string, string>) => {
  const target = values.get("current");
  if (target === undefined || target === "") return {};
  const name = LINKED_NAME.exec(target)?.[1];
  return {
    current:
      name ??
      `link ${target.replaceAll(/[^\w./+-]/gu, "?").slice(0, SHOWN_LENGTH)}`,
  };
};

const unitFacts = (
  values: ReadonlyMap<string, string>,
  file: UnitFileState,
): HostFacts["unit"] => {
  const workingDirectory = values.get("unit_working_directory") ?? "";
  const path = pathOf(values);
  return {
    file,
    ...(file === "maia" && path !== undefined && path !== "" ? { path } : {}),
    ...(file === "maia" && isPlainAbsolutePath(workingDirectory)
      ? { workingDirectory }
      : {}),
  };
};

/** The free-text facts, each checked against a shape Maia knows (see `shapes.ts`). */
const requiredFacts = (values: ReadonlyMap<string, string>) => ({
  arch: architecture(values.get("arch") ?? "unknown"),
  cgroupMagic: values.get("cgroup_magic") ?? "unknown",
  cgroupOutsideSys: optionalPath(values.get("cgroup_outside_sys") ?? ""),
  distro: distribution(values.get("distro") ?? ""),
  executors: parseExecutorFacts(values),
  kernel: kernelRelease(values.get("kernel") ?? "unknown"),
  landlockLsm: landlockLsm(values.get("landlock_lsm")),
  linger: lingerState(values.get("linger") ?? "unknown"),
  missingTools: missingTools(words(values.get("missing_tools"))),
  os: osName(values.get("os") ?? "unknown"),
  runtimes: namesMatching(values.get("runtimes"), RUNTIME_ID_PATTERN),
  systemdUser: systemdState(values.get("systemd_user") ?? ""),
  versions: namesMatching(values.get("versions"), RELEASE_ID_PATTERN),
});

/**
 * The probe prints the manifest's first line. The facts keep that text when
 * it decodes; otherwise the install stops on `manifest_invalid`. The text
 * serves the compare-and-set alone.
 */
const manifestField = (
  values: ReadonlyMap<string, string>,
  rootState: RootState,
) => {
  const manifest = values.get("manifest");
  return rootState === "maia" &&
    manifest !== undefined &&
    values.get("manifest_lines") === "1" &&
    readInstallManifest(manifest) !== undefined
    ? { manifest }
    : {};
};

const buildFacts = (values: ReadonlyMap<string, string>): ProbeParseResult => {
  const uid = integer(values.get("uid"));
  const root = values.get("root") ?? "";
  const home = values.get("home") ?? "";
  const rootState = rootStateOf(values.get("root_state"));
  const unitFile = unitFileStateOf(values.get("unit_file"));
  if (
    uid === undefined ||
    !root.startsWith("/") ||
    !home.startsWith("/") ||
    rootState === undefined ||
    unitFile === undefined
  ) {
    return { message: "The probe output is incomplete.", ok: false };
  }
  return {
    facts: {
      ...requiredFacts(values),
      ...optionalFacts(values),
      ...manifestField(values, rootState),
      ...currentFact(values),
      home: plainPath(home),
      root: plainPath(root),
      rootState,
      uid,
      unit: unitFacts(values, unitFile),
    },
    ok: true,
  };
};

/** Parses the probe's standard output; anything unexpected fails closed. */
export const parseProbeOutput = (output: string): ProbeParseResult => {
  const values = readLines(output);
  if (typeof values === "string") return { message: values, ok: false };
  if (values.get("probe") !== PROBE_SCHEMA || values.get("end") !== "1") {
    return {
      message: "The probe output is truncated or from another version.",
      ok: false,
    };
  }
  return buildFacts(values);
};
