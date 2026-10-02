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
        kernel: "6.17.0-41-generic",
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
