import { type HostFacts, parseProbeOutput } from "../host/index.js";

/**
 * The probe output of the owner's VPS (Ubuntu 25.10, Linux 6.17), recorded
 * on 2026-10-02 from the real probe script, with its paths kept.
 */
export const VPS_PROBE_OUTPUT = [
  "probe=maia.remote-probe/v1",
  "os=Linux",
  "arch=x86_64",
  "kernel=6.17.0-41-generic",
  "uid=1000",
  "user=ubuntu",
  "home=/home/ubuntu",
  "distro=Ubuntu 25.10",
  "cgroup_magic=63677270",
  "cgroup_outside_sys=",
  "delegated_controllers=cpu memory pids",
  "delegated_owner=1000",
  "landlock_lsm=yes",
  "landlock_abi=7",
  "systemd_version=257",
  "systemd_user=running",
  "linger=yes",
  "missing_tools=",
  "maia_units=maia-dev-linux-test.service maia-dev-node.service ",
  "unit_name=maia-node-dev-s10.service",
  "unit_load=not-found",
  "unit_active=inactive",
  "unit_file=absent",
  "root=/home/ubuntu/.maia-dev/s10-probe",
  "disk_available_kib=85734260",
  "root_state=absent",
  "versions=",
  "runtimes=",
  "end=1",
  "",
].join("\n");

/** The probe output of a macOS laptop (no systemd, no cgroups), recorded the same day. */
export const MACOS_PROBE_OUTPUT = [
  "probe=maia.remote-probe/v1",
  "os=Darwin",
  "arch=arm64",
  "kernel=27.2.0",
  "uid=501",
  "user=owner",
  "home=/Users/owner",
  "distro=",
  "cgroup_magic=unknown",
  "cgroup_outside_sys=",
  "delegated_controllers=missing",
  "delegated_owner=missing",
  "landlock_lsm=unknown",
  "landlock_abi=0",
  "systemd_version=",
  "systemd_user=",
  "linger=unknown",
  "missing_tools=systemctl",
  "maia_units=",
  "unit_name=maia-node-default.service",
  "unit_load=unknown",
  "unit_active=unknown",
  "unit_file=absent",
  "root=/Users/owner/.maia",
  "disk_available_kib=11397908",
  "root_state=absent",
  "versions=",
  "runtimes=",
  "end=1",
  "",
].join("\n");

const parsed = (output: string): HostFacts => {
  const result = parseProbeOutput(output);
  if (!result.ok) throw new TypeError(result.message);
  return result.facts;
};

/** The VPS facts with test overrides, for example a temporary home. */
export const supportedFacts = (
  overrides: Partial<HostFacts> = {},
): HostFacts => ({
  ...parsed(VPS_PROBE_OUTPUT),
  ...overrides,
});

export const macosFacts = (): HostFacts => parsed(MACOS_PROBE_OUTPUT);
