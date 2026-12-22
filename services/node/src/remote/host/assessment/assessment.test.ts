import { describe, expect, it } from "vitest";

import { macosFacts, supportedFacts } from "../../testing/facts.js";

import { assessHost, currentManifest } from "./assessment.js";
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
    expect(blockers[0]?.remedy).toContain(
      "maia-node service install --updater",
    );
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
    ["a foreign unit file", { unit: { file: "foreign" } }, "unit_foreign"],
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

  it.each([
    [
      "/home/ubuntu/.maia",
      "The default root ~/.maia also holds Maia's own account data. Pass another --root, for example ~/.maia-node.",
    ],
    [
      "/home/ubuntu/.maia-node",
      "Choose another --root, or move the existing directory aside yourself.",
    ],
  ])("explains how to recover a foreign root at %s", (root, remedy) => {
    expect(
      assessHost(supportedFacts({ root, rootState: "foreign" }), "dev-s10"),
    ).toEqual([
      {
        code: "root_foreign",
        message: `${root} exists and holds no Maia install.`,
        remedy,
      },
    ]);
  });

  it("names a recovery for a manifest Maia will not read", () => {
    const blockers = assessHost(
      supportedFacts({ manifest: "{", rootState: "maia" }),
      "dev-s10",
    );
    expect(blockers.map((blocker) => blocker.remedy)).toEqual([
      "Restore install.json from a backup you have checked. Otherwise install into another --root with another --profile, then stop and remove the old unit and root yourself.",
    ]);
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
    expect(blocker).toMatchObject({
      message:
        "Lingering is off for the remote user, so the user service would stop with the last SSH session.",
      remedy: "An administrator runs: sudo loginctl enable-linger 1000",
    });
  });

  it("points at the command that shows the whole kernel release", () => {
    const [blocker] = assessHost(
      supportedFacts({ kernel: "5.15.0" }),
      "dev-s10",
    );
    expect(blocker?.remedy).toBe(
      "Upgrade the kernel to 6.12 or later. Maia shows the leading version digits; run `uname -r` on the host for the full release.",
    );
  });

  it("names neither a user nor a profile of the host", () => {
    const blockers = assessHost(
      supportedFacts({
        delegatedOwner: 0,
        linger: "no",
        manifest: manifest("other"),
        rootState: "maia",
        systemdUser: "offline",
      }),
      "dev-s10",
    );
    expect(blockers.map((blocker) => blocker.code)).toEqual([
      "cgroup_delegation_unavailable",
      "systemd_user_unavailable",
      "linger_disabled",
      "profile_mismatch",
    ]);
    expect(blockers.map((blocker) => blocker.message)).toEqual([
      "The user manager of the remote user has no delegated cpu, memory and pids controllers.",
      "No systemd user manager answers for the remote user (state: offline).",
      "Lingering is off for the remote user, so the user service would stop with the last SSH session.",
      "/home/ubuntu/.maia-dev/s10-probe holds another profile; one root serves one profile.",
    ]);
  });

  it("names the unit by the profile the request asks for", () => {
    const [blocker] = assessHost(
      supportedFacts({ unit: { file: "foreign" } }),
      "dev-s10",
    );
    expect(blocker?.message).toBe(
      "~/.config/systemd/user/maia-node-dev-s10.service exists and Maia does not manage it.",
    );
  });

  it("never plans over a unit that serves another root of the same profile", () => {
    const facts = supportedFacts();
    const unit = { ...facts.unit, file: "maia" as const };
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

const A = "0.0.0-aaaaaaaaaaaa";
const B = "0.0.0-bbbbbbbbbbbb";
const recorded = (active: string, previous?: string) =>
  JSON.stringify({
    active,
    createdRoot: true,
    ...(previous === undefined ? {} : { previous }),
    profile: "dev-s10",
    releases: [
      { id: A, runtime: "node-cccccccccccc" },
      { id: B, runtime: "node-cccccccccccc" },
    ],
    schema: "maia.remote-install/v1",
    unit: "maia-node-dev-s10.service",
  });
const read = (manifest: string, current?: string) =>
  currentManifest(
    supportedFacts({
      manifest,
      ...(current === undefined ? {} : { current }),
    }),
  );

describe("the manifest and the current link", () => {
  it("takes the manifest as it is without a link or when they agree", () => {
    expect(read(recorded(A))?.active).toBe(A);
    expect(read(recorded(B, A), B)).toMatchObject({ active: B, previous: A });
  });

  it("takes the link as the active release when an interruption left the manifest one switch behind", () => {
    // The link moved to B, then the controller died before it wrote the manifest.
    expect(read(recorded(A), B)).toMatchObject({ active: B, previous: A });
  });

  it("takes a link back to the previous release as a rollback with no previous release", () => {
    const rolledBack = read(recorded(B, A), A);
    expect(rolledBack?.active).toBe(A);
    expect(rolledBack?.previous).toBeUndefined();
  });

  it("blocks a manifest that names an active release it does not list", () => {
    expect(
      codes(supportedFacts({ manifest: recorded("0.0.0-dddddddddddd") })),
    ).toContain("manifest_inconsistent");
    expect(codes(supportedFacts({ manifest: recorded(A) }))).not.toContain(
      "manifest_inconsistent",
    );
  });

  it("blocks a current link and a previous release the manifest does not list, naming what it lists", () => {
    const ghost = assessHost(
      supportedFacts({ current: "ghost", manifest: recorded(A) }),
      "dev-s10",
    );
    expect(ghost.map((blocker) => blocker.code)).toEqual([
      "manifest_inconsistent",
    ]);
    expect(ghost[0]?.message).toContain("ghost");
    expect(ghost[0]?.message).toContain(`it lists ${A}, ${B}`);
    const unlisted = assessHost(
      supportedFacts({ manifest: recorded(A, "0.0.0-dddddddddddd") }),
      "dev-s10",
    );
    expect(unlisted[0]?.message).toContain("previous release it does not list");
    expect(
      codes(supportedFacts({ current: B, manifest: recorded(A) })),
    ).not.toContain("manifest_inconsistent");
  });

  it("ignores a link to a release the manifest does not list", () => {
    expect(read(recorded(A), "0.0.0-dddddddddddd")?.active).toBe(A);
  });
});
