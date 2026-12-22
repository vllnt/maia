import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  HELPER_UNIT_SUBGROUP,
  helperUnitCgroupFor,
  NODE_UNIT_SUBGROUP,
} from "../../runtime/process/resource/index.js";

import { MANAGED_HEADER } from "./assessment/index.js";
import {
  helperUnitNameFor,
  UNIT_NAME_PATTERN,
  unitNameFor,
} from "./assessment/index.js";
import { type ServiceDefinition, serviceDefinition } from "./plan.js";
import {
  CRASH_LEDGER,
  isRenderable,
  renderCliLauncher,
  renderHelperUnit,
  renderLauncher,
  renderReleaseLaunch,
  renderUnit,
} from "./unit.js";

const service = serviceDefinition({
  home: "/home/ubuntu",
  profile: "dev-s10",
  releaseId: "0.0.0-0123456789ab",
  root: "/home/ubuntu/.maia",
  runtimeId: "node-bc17c508ffee",
});

describe("systemd user unit", () => {
  const unit = renderUnit(service, "Maia Node dev-s10");
  const lines = unit.split("\n");

  it("starts with the Maia header and runs the fixed entry point", () => {
    expect(lines[0]).toBe(MANAGED_HEADER);
    expect(lines).toContain(
      "ExecStart=/home/ubuntu/.maia/current/launch --desktop --profile dev-s10",
    );
  });

  it("names no release, so a switch leaves its text as it is", () => {
    const other = serviceDefinition({
      home: "/home/ubuntu",
      pathDirectories: ["/home/ubuntu/.local/bin"],
      profile: "dev-s10",
      releaseId: "0.0.1-fedcba987654",
      root: "/home/ubuntu/.maia",
      runtimeId: "node-111111111111",
    });
    expect(renderUnit(other, "Maia Node dev-s10")).toBe(unit);
    expect(unit).not.toContain("versions");
    expect(unit).not.toContain("0.0.0-0123456789ab");
  });

  it("delegates a cgroup subtree and keeps the hardening", () => {
    expect(lines).toEqual(
      expect.arrayContaining([
        "Delegate=yes",
        "DelegateSubgroup=node",
        "NoNewPrivileges=yes",
        "UMask=0077",
        "LimitCORE=0",
        "KillMode=mixed",
        "Restart=on-failure",
        "UnsetEnvironment=NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS",
        "WantedBy=default.target",
      ]),
    );
    expect(unit).not.toContain("MemoryDenyWriteExecute");
  });

  it("keeps the working directory under the root and leaves the environment to the entry script", () => {
    expect(lines).toContain(
      "WorkingDirectory=/home/ubuntu/.maia/profiles/dev-s10",
    );
    expect(unit).not.toMatch(/^Environment=/mu);
  });

  it.each<[string, Partial<ServiceDefinition>]>([
    ["a path with a space", { workingDirectory: "/home/ubuntu/a b" }],
    ["a specifier", { launcherPath: "/home/ubuntu/%h/bridge" }],
    ["a variable", { environment: [["PATH", "$PATH"]] }],
    ["a newline", { environment: [["MAIA_HOME", "/x\nExecStartPre=/bin/sh"]] }],
    ["an extra argument", { execStart: [...service.execStart, "--bad;id"] }],
    ["a helper unit path with a space", { helperUnitPath: "/home/ubuntu/a b" }],
  ])("refuses %s", (_label, overrides) => {
    const unsafe = { ...service, ...overrides };
    expect(isRenderable(unsafe)).toBe(false);
    expect(() => renderUnit(unsafe, "x")).toThrow(TypeError);
    expect(() => renderHelperUnit(unsafe, "x")).toThrow(TypeError);
  });

  it("renders the text a running Node was installed with, so an update never restarts it for the helper unit's sake", () => {
    expect(lines).toEqual([
      MANAGED_HEADER,
      "[Unit]",
      "Description=Maia Node dev-s10",
      "StartLimitIntervalSec=300",
      "StartLimitBurst=5",
      "",
      "[Service]",
      "WorkingDirectory=/home/ubuntu/.maia/profiles/dev-s10",
      "ExecStart=/home/ubuntu/.maia/current/launch --desktop --profile dev-s10",
      "Type=simple",
      "Restart=on-failure",
      "RestartSec=5",
      "TimeoutStopSec=30",
      "KillMode=mixed",
      "Delegate=yes",
      "DelegateSubgroup=node",
      "UMask=0077",
      "LimitCORE=0",
      "NoNewPrivileges=yes",
      "LockPersonality=yes",
      "RestrictRealtime=yes",
      "RestrictSUIDSGID=yes",
      "SystemCallArchitectures=native",
      "UnsetEnvironment=NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS",
      `ExecStopPost=/bin/sh -c '[ "$$SERVICE_RESULT" = success ] || date +%%s >> /home/ubuntu/.maia/profiles/dev-s10/crashes'`,
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ]);
  });
});

describe("helper unit", () => {
  const helper = renderHelperUnit(service, "Maia Node dev-s10");

  it("renders exactly one placeholder service that owns a delegated cgroup and ends it all with the unit", () => {
    expect(helper.split("\n")).toEqual([
      MANAGED_HEADER,
      "[Unit]",
      "Description=Maia Node dev-s10 helpers",
      "StartLimitIntervalSec=300",
      "StartLimitBurst=5",
      "",
      "[Service]",
      "WorkingDirectory=/home/ubuntu/.maia/profiles/dev-s10",
      "ExecStart=/bin/sleep infinity",
      "Type=simple",
      "Restart=always",
      "RestartSec=5",
      "TimeoutStopSec=30",
      "KillMode=control-group",
      "KillSignal=SIGKILL",
      "SuccessExitStatus=SIGKILL",
      "Delegate=yes",
      "DelegateSubgroup=holder",
      "UMask=0077",
      "LimitCORE=0",
      "NoNewPrivileges=yes",
      "LockPersonality=yes",
      "RestrictRealtime=yes",
      "RestrictSUIDSGID=yes",
      "SystemCallArchitectures=native",
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ]);
  });

  it("names no release, and a switch leaves its text as it is", () => {
    const other = serviceDefinition({
      home: "/home/ubuntu",
      pathDirectories: ["/home/ubuntu/.local/bin"],
      profile: "dev-s10",
      releaseId: "0.0.1-fedcba987654",
      root: "/home/ubuntu/.maia",
      runtimeId: "node-111111111111",
    });
    expect(renderHelperUnit(other, "Maia Node dev-s10")).toBe(helper);
    expect(helper).not.toContain("versions");
  });

  it("is a different unit from the Node's, in a different name space", () => {
    expect(service.helperUnitName).toBe("maia-helpers-dev-s10.service");
    expect(service.helperUnitPath).toBe(
      "/home/ubuntu/.config/systemd/user/maia-helpers-dev-s10.service",
    );
    // A profile named like a helper unit must not turn one profile's helper unit into another's Node unit.
    ["helpers", "dev-s10-helpers", "node-x"].forEach((profile) => {
      expect(UNIT_NAME_PATTERN.test(helperUnitNameFor(profile))).toBe(false);
      expect(helperUnitNameFor(profile)).not.toBe(unitNameFor(profile));
    });
  });

  it("names the units and subgroups a Node derives its helper unit's cgroup from", () => {
    const node = renderUnit(service, "Maia Node dev-s10").split("\n");
    expect(node).toContain(`DelegateSubgroup=${NODE_UNIT_SUBGROUP}`);
    expect(helper.split("\n")).toContain(
      `DelegateSubgroup=${HELPER_UNIT_SUBGROUP}`,
    );
    expect(
      helperUnitCgroupFor(
        `0::/app.slice/${service.unitName}/${NODE_UNIT_SUBGROUP}\n`,
      ),
    ).toBe(`/app.slice/${service.helperUnitName}`);
  });

  it("leaves a restart of the Node alone: neither unit requires, orders or binds the other", () => {
    const COUPLING =
      /^(After|Before|BindsTo|Conflicts|OnFailure|OnSuccess|PartOf|PropagatesReloadTo|PropagatesStopTo|ReloadPropagatedFrom|Requires|RequiresMountsFor|Requisite|StopPropagatedFrom|Upholds|Wants)=/mu;
    const node = renderUnit(service, "Maia Node dev-s10");
    expect(helper).not.toMatch(COUPLING);
    expect(node).not.toMatch(COUPLING);
    expect(node).not.toContain(service.helperUnitName);
    expect(helper).not.toContain(service.unitName);
  });
});

describe("crash recorder", () => {
  const SYSTEMD_ESCAPES = /^ExecStopPost=\/bin\/sh -c '(.*)'$/u;

  /** Runs the unit's recorder as systemd would, with the unit's escapes resolved. */
  const stopWith = (result: string) => {
    const home = mkdtempSync(join(tmpdir(), "maia-recorder-"));
    try {
      const own = serviceDefinition({
        home,
        profile: "dev-s10",
        releaseId: "0.0.0-0123456789ab",
        root: join(home, ".maia"),
        runtimeId: "node-bc17c508ffee",
      });
      mkdirSync(own.workingDirectory, { recursive: true });
      const line = renderUnit(own, "x")
        .split("\n")
        .find((candidate) => candidate.startsWith("ExecStopPost="));
      const body = SYSTEMD_ESCAPES.exec(line ?? "")?.[1] ?? "";
      execFileSync(
        "/bin/sh",
        ["-c", body.replaceAll("$$", "$").replaceAll("%%", "%")],
        { env: { ["SERVICE_RESULT"]: result } },
      );
      try {
        return readFileSync(join(own.workingDirectory, CRASH_LEDGER), "utf8");
      } catch {
        return "";
      }
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  };

  it.each([
    "exit-code",
    "signal",
    "core-dump",
    "timeout",
    "watchdog",
    "start-limit-hit",
  ])("records the second of an exit with result %s", (result) => {
    expect(stopWith(result)).toMatch(/^\d{10,}\n$/u);
  });

  it("records nothing for a clean stop", () => {
    expect(stopWith("success")).toBe("");
  });
});

describe("bridge launcher", () => {
  it("execs the fixed entry point and names no release", () => {
    expect(renderLauncher(service).split("\n")).toEqual([
      "#!/bin/sh",
      `${MANAGED_HEADER}: the SSH stdio bridge to this Node.`,
      "exec '/home/ubuntu/.maia/current/launch' bridge --profile 'dev-s10'",
      "",
    ]);
  });
});

describe("release entry script", () => {
  it("sets the unit's environment and runs the release's bundle on its runtime", () => {
    expect(renderReleaseLaunch(service).split("\n")).toEqual([
      "#!/bin/sh",
      `${MANAGED_HEADER}: the entry point of one release.`,
      "unset NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS",
      "export MAIA_HOME='/home/ubuntu/.maia'",
      "export PATH='/home/ubuntu/.maia/versions/0.0.0-0123456789ab/bin:/home/ubuntu/.maia/runtime/node-bc17c508ffee/bin:/usr/local/bin:/usr/bin:/bin'",
      "export XDG_RUNTIME_DIR='/home/ubuntu/.maia/run'",
      "export XDG_STATE_HOME='/home/ubuntu/.maia/profiles/dev-s10/state'",
      `exec '/home/ubuntu/.maia/runtime/node-bc17c508ffee/bin/node' '/home/ubuntu/.maia/versions/0.0.0-0123456789ab/maia-node.mjs' "$@"`,
      "",
    ]);
  });
});

describe("CLI launcher", () => {
  it("runs the release's CLI on the pinned runtime, whatever node PATH finds", () => {
    expect(
      renderCliLauncher({
        cli: "/home/ubuntu/.maia/versions/0.0.0-0123456789ab/maia.mjs",
        runtime: "/home/ubuntu/.maia/runtime/node-bc17c508ffee/bin/node",
      }).split("\n"),
    ).toEqual([
      "#!/bin/sh",
      `${MANAGED_HEADER}: the maia CLI of this release.`,
      "unset NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS",
      `exec '/home/ubuntu/.maia/runtime/node-bc17c508ffee/bin/node' '/home/ubuntu/.maia/versions/0.0.0-0123456789ab/maia.mjs' "$@"`,
      "",
    ]);
    expect(() =>
      renderCliLauncher({ cli: "maia.mjs", runtime: "/usr/bin/node" }),
    ).toThrow(TypeError);
  });
});
