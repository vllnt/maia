import { describe, expect, it } from "vitest";

import { macosFacts, supportedFacts } from "../testing/facts.js";

import { assessHost } from "./assessment.js";
import type { HostFacts } from "./facts.js";

const codes = (facts: HostFacts, profile = "dev-s10") =>
  assessHost(facts, profile).map((blocker) => blocker.code);

const manifest = (profile: string) =>
  JSON.stringify({
    active: "0.0.0-aaaaaaaaaaaa",
    createdRoot: true,
    profile,
    releases: [{ id: "0.0.0-aaaaaaaaaaaa", runtime: "node-bbbbbbbbbbbb" }],
    schema: "maia.remote-install/v1",
    unit: `maia-node-${profile}.service`,
  });

describe("host assessment", () => {
  it("qualifies the recorded VPS", () => {
    expect(assessHost(supportedFacts(), "dev-s10")).toEqual([]);
  });

  it("fails a macOS host closed with the reason", () => {
    const blockers = assessHost(
      { ...macosFacts(), root: "/Users/owner/.maia" },
      "default",
    );
    expect(blockers.map((blocker) => blocker.code)).toEqual(["unsupported_os"]);
    expect(blockers[0]?.message).toContain("this host runs Darwin");
  });

  it.each<[string, Partial<HostFacts>, string]>([
    ["arm64", { arch: "aarch64" }, "unsupported_architecture"],
    ["a 6.8 kernel", { kernel: "6.8.0-45-generic" }, "kernel_too_old"],
    ["Landlock ABI 5", { landlockAbi: 5 }, "landlock_unavailable"],
    ["no cgroup v2", { cgroupMagic: "1021994" }, "cgroup_v2_unavailable"],
    [
      "a cgroup2 mount outside /sys",
      { cgroupOutsideSys: "/mnt/cg" },
      "cgroupfs_outside_sys",
    ],
    [
      "no pids delegation",
      { delegatedControllers: ["cpu", "memory"] },
      "cgroup_delegation_unavailable",
    ],
    [
      "a foreign delegated owner",
      { delegatedOwner: 0 },
      "cgroup_delegation_unavailable",
    ],
    ["systemd 250", { systemdVersion: 250 }, "systemd_too_old"],
    ["no user manager", { systemdUser: "offline" }, "systemd_user_unavailable"],
    ["lingering off", { linger: "no" }, "linger_disabled"],
    ["no sha256sum", { missingTools: ["sha256sum"] }, "tools_missing"],
    ["a root outside home", { root: "/opt/maia" }, "root_invalid"],
    ["the home itself", { root: "/home/ubuntu" }, "root_invalid"],
    ["a foreign root", { rootState: "foreign" }, "root_foreign"],
    ["a symlinked root", { rootState: "symlink" }, "root_foreign"],
    [
      "a foreign unit file",
      {
        unit: {
          active: "inactive",
          file: "foreign",
          load: "loaded",
          name: "maia-node-dev-s10.service",
        },
      },
      "unit_foreign",
    ],
    [
      "an unreadable manifest",
      { manifest: "{", rootState: "maia" },
      "manifest_invalid",
    ],
    [
      "another profile's root",
      { manifest: manifest("other"), rootState: "maia" },
      "profile_mismatch",
    ],
  ])("blocks %s", (_label, overrides, code) => {
    expect(codes(supportedFacts(overrides))).toEqual([code]);
  });

  it("infers Landlock from the LSM list on 6.12+ when the ABI is unknown", () => {
    const { landlockAbi: _known, ...facts } = supportedFacts();
    expect(codes(facts)).toEqual([]);
    expect(codes({ ...facts, landlockLsm: "unknown" })).toEqual([
      "landlock_unavailable",
    ]);
  });

  it("names the manual step for lingering instead of changing it", () => {
    const [blocker] = assessHost(supportedFacts({ linger: "no" }), "dev-s10");
    expect(blocker?.remedy).toBe(
      "An administrator runs: sudo loginctl enable-linger ubuntu",
    );
  });

  it("never plans over a unit that serves another root of the same profile", () => {
    const facts = supportedFacts();
    const unit = {
      ...facts.unit,
      active: "active",
      file: "maia" as const,
      load: "loaded",
    };
    expect(
      codes({
        ...facts,
        unit: {
          ...unit,
          workingDirectory: "/home/ubuntu/.maia-b/profiles/dev-s10",
        },
      }),
    ).toEqual(["unit_foreign"]);
    expect(
      codes({
        ...facts,
        unit: { ...unit, workingDirectory: `${facts.root}/profiles/dev-s10` },
      }),
    ).toEqual([]);
  });

  it("reports every blocker at once", () => {
    expect(
      codes(
        supportedFacts({ kernel: "5.15.0", linger: "no", systemdVersion: 249 }),
      ),
    ).toEqual(["kernel_too_old", "systemd_too_old", "linger_disabled"]);
  });
});
