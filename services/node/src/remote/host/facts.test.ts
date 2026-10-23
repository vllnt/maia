import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MACOS_PROBE_OUTPUT, VPS_PROBE_OUTPUT } from "../testing/facts.js";

import { assessHost } from "./assessment.js";
import { parseProbeOutput, parseRootSpec, renderProbeScript } from "./facts.js";
import { bootstrapArguments } from "./quote.js";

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
        maiaUnits: ["maia-dev-linux-test.service", "maia-dev-node.service"],
        rootState: "absent",
        systemdVersion: 257,
        unit: { file: "absent", load: "not-found" },
      },
      ok: true,
    });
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
    const installed = VPS_PROBE_OUTPUT.replace(
      "unit_file=absent",
      "unit_file=maia\nunit_working_directory=/home/ubuntu/.maia/profiles/dev-s10",
    ).replace(
      "root_state=absent",
      'root_state=maia\nmanifest={"x":1}\nmanifest_lines=1',
    );
    const one = parseProbeOutput(installed);
    expect(one.ok && one.facts.unit.workingDirectory).toBe(
      "/home/ubuntu/.maia/profiles/dev-s10",
    );
    expect(one.ok && one.facts.manifest).toBe('{"x":1}');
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
      VPS_PROBE_OUTPUT.replace("user=ubuntu", "user=ub\u001Bu"),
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

describe("free-text probe facts", () => {
  it.each([
    ["os", withLine("os", SECRET), "unsupported_os"],
    ["arch", withLine("arch", SECRET), "unsupported_architecture"],
    ["kernel", withLine("kernel", SECRET), "kernel_too_old"],
    ["distro", withLine("distro", SECRET), undefined],
    [
      "user",
      withLine("linger", "no", withLine("user", SECRET)),
      "linger_disabled",
    ],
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
    [
      "unit name",
      withLine("unit_file", "foreign", withLine("unit_name", SECRET)),
      "unit_foreign",
    ],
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
      user: "ubuntu",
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
    [`Ubuntu ${SECRET}`, "Ubuntu"],
    [SECRET, ""],
  ])("reads the distribution %j as %j", (printed, shown) => {
    const result = parseProbeOutput(withLine("distro", printed));
    expect(result.ok && result.facts.distro).toBe(shown);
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

describe("probe script", () => {
  it("runs on this machine without creating anything and parses", async () => {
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
    expect(parsed.facts.os).toBe(platform() === "darwin" ? "Darwin" : "Linux");
    expect(parsed.facts.root).toBe(`${home}/.maia`);
    expect(parsed.facts.rootState).toBe("absent");
    expect(await readdir(home)).toEqual([]);
    expect(assessHost(parsed.facts, "default").map(({ code }) => code)).toEqual(
      platform() === "darwin" ? ["unsupported_os"] : expect.any(Array),
    );
  });
});
