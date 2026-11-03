import { describe, expect, it } from "vitest";

import { MANAGED_HEADER } from "./facts.js";
import { type ServiceDefinition, serviceDefinition } from "./plan.js";
import {
  isRenderable,
  renderCliLauncher,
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
        "UnsetEnvironment=NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS MAIA_NODE_TEST_MODE MAIA_NODE_TEST_RUNTIME_ROOT",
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
  ])("refuses %s", (_label, overrides) => {
    const unsafe = { ...service, ...overrides };
    expect(isRenderable(unsafe)).toBe(false);
    expect(() => renderUnit(unsafe, "x")).toThrow(TypeError);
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
      "unset NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS MAIA_NODE_TEST_MODE MAIA_NODE_TEST_RUNTIME_ROOT",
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
      "unset NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS MAIA_NODE_TEST_MODE MAIA_NODE_TEST_RUNTIME_ROOT",
      `exec '/home/ubuntu/.maia/runtime/node-bc17c508ffee/bin/node' '/home/ubuntu/.maia/versions/0.0.0-0123456789ab/maia.mjs' "$@"`,
      "",
    ]);
    expect(() =>
      renderCliLauncher({ cli: "maia.mjs", runtime: "/usr/bin/node" }),
    ).toThrow(TypeError);
  });
});
