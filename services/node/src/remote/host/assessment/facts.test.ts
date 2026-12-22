import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MACOS_PROBE_OUTPUT, VPS_PROBE_OUTPUT } from "../../testing/facts.js";

import { assessHost, currentManifest } from "./assessment.js";
import { writeInstallManifest } from "./executors/index.js";
import { bootstrapArguments } from "./executors/index.js";
import { parseProbeOutput, parseRootSpec, renderProbeScript } from "./facts.js";

const homes: string[] = [];
const SECRET = "sk-live-SECRET";

afterEach(async () => {
  await Promise.all(
    homes.splice(0).map((home) => rm(home, { force: true, recursive: true })),
  );
});

describe("probe output", () => {
  it("reads the recorded VPS probe into facts", () => {
    const result = parseProbeOutput(VPS_PROBE_OUTPUT);
    expect(result).toMatchObject({
      facts: {
        arch: "x86_64",
        cgroupMagic: "63677270",
        delegatedControllers: ["cpu", "memory", "pids"],
        delegatedOwner: 1000,
        diskAvailableBytes: 85_734_260 * 1024,
        kernel: "6.17.0",
        landlockAbi: 7,
        linger: "yes",
        rootState: "absent",
        systemdVersion: 257,
        uid: 1000,
        unit: { file: "absent" },
      },
      ok: true,
    });
    expect(result.ok && Object.keys(result.facts.unit)).toEqual(["file"]);
  });

  it("leaves unknown values out instead of inventing them", () => {
    const result = parseProbeOutput(MACOS_PROBE_OUTPUT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts.os).toBe("Darwin");
    expect(result.facts).not.toHaveProperty("delegatedControllers");
    expect(result.facts).not.toHaveProperty("delegatedOwner");
    expect(result.facts).not.toHaveProperty("systemdVersion");
    expect(result.facts.missingTools).toEqual(["systemctl"]);
  });

  it("reads a Maia unit's root and keeps a one-line manifest alone", () => {
    const written =
      '{"createdRoot":true,"profile":"dev-s10","releases":[],"schema":"maia.remote-install/v1","unit":"maia-node-dev-s10.service"}';
    const installed = VPS_PROBE_OUTPUT.replace(
      "unit_file=absent",
      "unit_file=maia\nunit_working_directory=/home/ubuntu/.maia/profiles/dev-s10",
    ).replace(
      "root_state=absent",
      `root_state=maia\nmanifest=${written}\nmanifest_lines=1`,
    );
    const one = parseProbeOutput(installed);
    expect(one.ok && one.facts.unit.workingDirectory).toBe(
      "/home/ubuntu/.maia/profiles/dev-s10",
    );
    expect(one.ok && one.facts.manifest).toBe(written);
    const two = parseProbeOutput(
      installed.replace("manifest_lines=1", "manifest_lines=2"),
    );
    expect(two.ok && "manifest" in two.facts).toBe(false);
  });

  it.each([
    ["a truncated answer", VPS_PROBE_OUTPUT.replace("end=1\n", "")],
    [
      "another schema",
      VPS_PROBE_OUTPUT.replace("remote-probe/v1", "remote-probe/v9"),
    ],
    ["a duplicated key", `${VPS_PROBE_OUTPUT}os=Linux\n`],
    ["a line without a key", VPS_PROBE_OUTPUT.replace("os=Linux", "=Linux")],
    [
      "a control character",
      VPS_PROBE_OUTPUT.replace("os=Linux", "os=Li\u001Bnux"),
    ],
    [
      "a C1 control character",
      VPS_PROBE_OUTPUT.replace("distro=", "distro=\u009B31m"),
    ],
    [
      "an unknown root state",
      VPS_PROBE_OUTPUT.replace("root_state=absent", "root_state=odd"),
    ],
    ["too many lines", "x=1\n".repeat(70)],
    ["no output", ""],
  ])("fails closed on %s", (_label, output) => {
    expect(parseProbeOutput(output).ok).toBe(false);
  });

  it.each([
    ["a repeated key", `${SECRET}=a\n${SECRET}=b\n`],
    ["an over-long value", `${SECRET}=${"x".repeat(10_000)}\n`],
    ["a control character", `${SECRET}=a\u001Bb\n`],
    ["a line without a separator", `${SECRET}\n`],
  ])("never repeats the text of %s", (_label, extra) => {
    const result = parseProbeOutput(
      VPS_PROBE_OUTPUT.replace("end=1\n", `${extra}end=1\n`),
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(result).toEqual({
      message: expect.stringMatching(/^The probe printed an? [a-z ]+\.$/u),
      ok: false,
    });
  });
});

const withLine = (key: string, value: string, output = VPS_PROBE_OUTPUT) =>
  output.replace(new RegExp(`^${key}=.*$`, "mu"), `${key}=${value}`);

const MAIA_UNIT = withLine(
  "unit_file",
  `maia\nunit_working_directory=${SECRET}`,
);

const RELEASE = "0.1.0-canary.2-0123456789ab";
const RUNTIME = "node-0123456789ab";
const MANIFEST = {
  active: RELEASE,
  createdRoot: true,
  profile: "dev-s10",
  releases: [{ id: RELEASE, runtime: RUNTIME }],
  schema: "maia.remote-install/v1",
  unit: "maia-node-dev-s10.service",
} as const;

const installedWith = (manifest: string) =>
  withLine("root_state", `maia\nmanifest=${manifest}\nmanifest_lines=1`);

describe("free-text probe facts", () => {
  it.each([
    ["os", withLine("os", SECRET), "unsupported_os"],
    ["arch", withLine("arch", SECRET), "unsupported_architecture"],
    ["kernel", withLine("kernel", SECRET), "kernel_too_old"],
    ["distro", withLine("distro", SECRET), undefined],
    [
      "systemd state",
      withLine("systemd_user", SECRET),
      "systemd_user_unavailable",
    ],
    ["linger", withLine("linger", SECRET), "linger_disabled"],
    [
      "cgroup mount",
      withLine("cgroup_outside_sys", SECRET),
      "cgroupfs_outside_sys",
    ],
    ["missing tools", withLine("missing_tools", SECRET), "tools_missing"],
    ["unit working directory", MAIA_UNIT, "unit_foreign"],
    ["home", withLine("home", `/home/${SECRET} x`), "root_invalid"],
    ["root", withLine("root", `/home/${SECRET} x/.maia`), "root_invalid"],
  ])("never repeats a %s that fits no known shape", (_label, output, code) => {
    const result = parseProbeOutput(output);
    if (!result.ok) throw new TypeError(result.message);
    const blockers = assessHost(result.facts, "dev-s10");
    expect(JSON.stringify([result.facts, blockers])).not.toContain(SECRET);
    expect(blockers.map((blocker) => blocker.code)).toEqual(
      code === undefined ? [] : [code],
    );
  });

  it("keeps what the recorded hosts print", () => {
    const vps = parseProbeOutput(VPS_PROBE_OUTPUT);
    expect(vps.ok && vps.facts).toMatchObject({
      arch: "x86_64",
      distro: "Ubuntu 25.10",
      kernel: "6.17.0",
      linger: "yes",
      os: "Linux",
    });
    const mac = parseProbeOutput(MACOS_PROBE_OUTPUT);
    expect(mac.ok && mac.facts).toMatchObject({
      arch: "arm64",
      distro: "",
      kernel: "27.2.0",
      os: "Darwin",
    });
  });

  it.each([
    ["Ubuntu 22.04.4 LTS", "Ubuntu 22.04.4"],
    ["Debian GNU/Linux 12 (bookworm)", "Debian GNU/Linux 12"],
    ["Alpine Linux v3.19", "Alpine Linux v3.19"],
    ["Arch Linux", "Arch Linux"],
    ["Amazon Linux 2023.0.20230308", "Amazon Linux 2023.0.20230308"],
    ["Amazon Linux 2", "Amazon Linux 2"],
    ["Ubuntu 22.04.4.5.6", "Ubuntu"],
    ["Ubuntu 22.04x", "Ubuntu"],
    [`Ubuntu ${SECRET}`, "Ubuntu"],
    [SECRET, ""],
  ])("reads the distribution %j as %j", (printed, shown) => {
    const result = parseProbeOutput(withLine("distro", printed));
    expect(result.ok && result.facts.distro).toBe(shown);
  });

  it("ignores a line for a fact Maia does not read", () => {
    const result = parseProbeOutput(
      VPS_PROBE_OUTPUT.replace(
        "end=1\n",
        [
          `user=${SECRET}`,
          `maia_units=${SECRET}`,
          `unit_name=${SECRET}`,
          `unit_load=${SECRET}`,
          `unit_active=${SECRET}`,
          "end=1\n",
        ].join("\n"),
      ),
    );
    if (!result.ok) throw new TypeError(result.message);
    expect(JSON.stringify(result.facts)).not.toContain(SECRET);
  });

  it("keeps a manifest Maia wrote", () => {
    const wrote = parseProbeOutput(
      installedWith(writeInstallManifest(MANIFEST)),
    );
    expect(wrote.ok && wrote.facts.manifest).toBe(
      writeInstallManifest(MANIFEST),
    );
    expect(wrote.ok && currentManifest(wrote.facts)?.active).toBe(RELEASE);
  });

  it.each([
    ["a release ID Maia never generates", { ...MANIFEST, active: SECRET }],
    ["a previous release", { ...MANIFEST, previous: SECRET }],
    [
      "a runtime ID",
      { ...MANIFEST, releases: [{ id: RELEASE, runtime: SECRET }] },
    ],
  ])("shows nothing of a manifest with %s", (_label, manifest) => {
    const result = parseProbeOutput(installedWith(JSON.stringify(manifest)));
    if (!result.ok) throw new TypeError(result.message);
    const blockers = assessHost(result.facts, "dev-s10");
    expect(result.facts).not.toHaveProperty("manifest");
    expect(JSON.stringify([result.facts, blockers])).not.toContain(SECRET);
    expect(blockers.map((blocker) => blocker.code)).toEqual([
      "manifest_invalid",
    ]);
  });

  it("reads a manifest by content and keeps its probed text for the compare-and-set", () => {
    const spaced = JSON.stringify(
      { ...MANIFEST, note: SECRET },
      undefined,
      1,
    ).replaceAll("\n", " ");
    const result = parseProbeOutput(installedWith(spaced));
    if (!result.ok) throw new TypeError(result.message);
    expect(result.facts.manifest).toBe(spaced);
    expect(currentManifest(result.facts)).toEqual(MANIFEST);
    expect(assessHost(result.facts, "dev-s10")).toEqual([]);
  });

  it.each([
    [
      "a tab between fields",
      JSON.stringify(MANIFEST, undefined, "\t").replaceAll("\n", ""),
    ],
    ["a carriage return at the end", `${JSON.stringify(MANIFEST)}\r`],
  ])("reads a manifest with %s as JSON whitespace", (_label, text) => {
    const result = parseProbeOutput(installedWith(text));
    if (!result.ok) throw new TypeError(result.message);
    expect(result.facts.manifest).toBe(text);
    expect(currentManifest(result.facts)).toEqual(MANIFEST);
    expect(assessHost(result.facts, "dev-s10")).toEqual([]);
  });

  it("refuses a manifest line that holds any other control", () => {
    const text = `{\u001B[2J ${JSON.stringify(MANIFEST).slice(1)}`;
    expect(parseProbeOutput(installedWith(text)).ok).toBe(false);
  });

  it("lists the releases and runtimes in Maia's own ID formats", () => {
    const result = parseProbeOutput(
      withLine(
        "runtimes",
        `${RUNTIME} ${SECRET}`,
        withLine("versions", `${RELEASE} ${SECRET} 1.2.3`),
      ),
    );
    expect(result.ok && result.facts.versions).toEqual([RELEASE]);
    expect(result.ok && result.facts.runtimes).toEqual([RUNTIME]);
  });

  it("does not repeat the profile of a manifest that does not decode", () => {
    const manifest = JSON.stringify({ profile: `${SECRET} x` });
    const result = parseProbeOutput(
      withLine("root_state", `maia\nmanifest=${manifest}\nmanifest_lines=1`),
    );
    if (!result.ok) throw new TypeError(result.message);
    const blockers = assessHost(result.facts, "dev-s10");
    expect(blockers.map((blocker) => blocker.code)).toEqual([
      "manifest_invalid",
    ]);
    expect(JSON.stringify(blockers)).not.toContain(SECRET);
  });
});

describe("root specification", () => {
  it("accepts a home-relative or plain absolute root", () => {
    expect(parseRootSpec("~/.maia")).toEqual({
      kind: "home",
      segments: [".maia"],
    });
    expect(parseRootSpec("/srv/maia")).toEqual({
      kind: "absolute",
      path: "/srv/maia",
    });
  });

  it.each(["~", "~/", "~/../x", "relative", "/a/./b", "/a b", "~/$(id)"])(
    "refuses %s",
    (value) => {
      expect(parseRootSpec(value)).toBeUndefined();
    },
  );
});

/**
 * The probe hashes every executor it accepts on this machine, and a native
 * `claude` alone can be hundreds of megabytes.
 */
const REAL_PROBE_TIMEOUT_MS = 30_000;

describe("probe script", () => {
  it(
    "runs on this machine without creating anything and parses",
    async () => {
      const home = await mkdtemp(join("/tmp", "maia-probe-"));
      homes.push(home);
      const script = renderProbeScript({
        root: { kind: "home", segments: [".maia"] },
        unit: "maia-node-default.service",
      });
      const result = spawnSync("/bin/sh", [...bootstrapArguments(script)], {
        encoding: "utf8",
        env: {
          ["HOME"]: home,
          ["LC_ALL"]: "C",
          ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin",
        },
      });
      expect(result.status).toBe(0);
      const parsed = parseProbeOutput(result.stdout);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.facts.os).toBe(
        platform() === "darwin" ? "Darwin" : "Linux",
      );
      expect(parsed.facts.root).toBe(`${home}/.maia`);
      expect(parsed.facts.rootState).toBe("absent");
      expect(await readdir(home)).toEqual([]);
      expect(
        assessHost(parsed.facts, "default").map(({ code }) => code),
      ).toEqual(
        platform() === "darwin" ? ["unsupported_os"] : expect.any(Array),
      );
    },
    REAL_PROBE_TIMEOUT_MS,
  );
});
