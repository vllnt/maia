import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { COLOR_PORTS, FRONT_PORT } from "./colors.ts";

const deploy = (name: string): string =>
  readFileSync(
    join(import.meta.dirname, "..", "..", "..", "deploy", name),
    "utf8",
  );

const colour = deploy("maia-web@.service");
const front = deploy("maia-web-front.service");

/** The lines that keep a unit narrow: both units carry every one of them. */
const HARDENING = [
  "UMask=0077",
  "NoNewPrivileges=yes",
  "LockPersonality=yes",
  "RestrictRealtime=yes",
  "RestrictSUIDSGID=yes",
  "SystemCallArchitectures=native",
  "UnsetEnvironment=NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS",
];

/** The `sh -c` script of the colour unit, as systemd hands it to the shell, with the server swapped for an echo. */
const guard = (): string => {
  const line = colour
    .split("\n")
    .find((candidate) => candidate.startsWith("ExecStart="));
  const script = /'([^']+)'/u.exec(line ?? "")?.[1] ?? "";
  return script
    .replaceAll("$$", "$")
    .replace("exec node server.js", 'echo "$PORT"');
};

/** What the guard prints, and the code it ends with, for an instance name. */
const portOf = (instance: string): { code: number; out: string } => {
  try {
    const out = execFileSync("/bin/sh", ["-c", guard(), "maia-web", instance], {
      encoding: "utf8",
    });
    return { code: 0, out: out.trim() };
  } catch (error) {
    const status =
      error instanceof Error && "status" in error ? Number(error.status) : -1;
    return { code: status, out: "" };
  }
};

describe("the systemd units", () => {
  it("map each colour to its port, the same ports the swap and the proxy use", () => {
    expect(portOf("blue")).toStrictEqual({
      code: 0,
      out: String(COLOR_PORTS.blue),
    });
    expect(portOf("green")).toStrictEqual({
      code: 0,
      out: String(COLOR_PORTS.green),
    });
  });

  it("run no other instance name", () => {
    expect(portOf("red")).toStrictEqual({ code: 78, out: "" });
    expect(portOf("../blue")).toStrictEqual({ code: 78, out: "" });
  });

  it("keep the three ports apart", () => {
    expect(
      new Set([FRONT_PORT, COLOR_PORTS.blue, COLOR_PORTS.green]).size,
    ).toBe(3);
    expect(front).toContain(String(FRONT_PORT));
  });

  it("serve the release a colour's link points at, bound to the loopback address", () => {
    expect(colour).toContain(
      "WorkingDirectory=%h/.maia/web-state/colors/%i/apps/web",
    );
    expect(colour).toContain("Environment=HOSTNAME=127.0.0.1");
  });

  it("treat Next's exit 143 on SIGTERM as a clean stop, and never restart a bad instance", () => {
    expect(colour).toContain("SuccessExitStatus=143");
    expect(colour).toContain("RestartPreventExitStatus=78");
    expect(front).toContain("RestartPreventExitStatus=78");
  });

  it.each(HARDENING)("carry %s in both units", (line) => {
    expect(colour).toContain(line);
    expect(front).toContain(line);
  });

  it("run the front proxy from the installed program with the Node's port from configuration", () => {
    expect(front).toContain("ExecStart=%h/.local/bin/maia-web-front");
    expect(front).toContain("Environment=MAIA_WEB_NODE_PORT=");
  });
});
