import {
  type ExecutableOverrides,
  PROBE_TOOLS,
  renderExecutorProbeLines,
  shellQuote,
} from "../executors/index.js";

/** The first line of every install file Maia writes outside its root. */
export const MANAGED_HEADER = "# Managed by Maia (maia.remote-install/v1)";

export const PROBE_SCHEMA = "maia.remote-probe/v1";

/** Where the install lives: under the remote home, or an absolute path. */
export type RootSpec =
  | { readonly kind: "absolute"; readonly path: string }
  | { readonly kind: "home"; readonly segments: readonly string[] };

/** The shell word that names the root on the host. */
export const rootWord = (spec: RootSpec): string =>
  spec.kind === "absolute"
    ? shellQuote(spec.path)
    : `"$HOME"/${shellQuote(spec.segments.join("/"))}`;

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
