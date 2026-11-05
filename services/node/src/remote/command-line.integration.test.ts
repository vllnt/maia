import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { makeTestHome, removeTestHome, type TestHome } from "./testing/host.js";
import { writeReleaseStage } from "./testing/release.js";

vi.setConfig({ testTimeout: 60_000 });

const BIN = fileURLToPath(new URL("../../dist/bin/", import.meta.url));

let home: TestHome;
let release: string;

beforeAll(async () => {
  home = await makeTestHome();
  const staged = join(home.home, "release");
  await mkdir(staged);
  release = await writeReleaseStage(staged);
});

afterAll(async () => {
  await removeTestHome(home);
});

type Run = {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};

/** Runs the built command against a host that cannot run a Node, so the install stops after its probe step. */
const install = async (...flags: string[]): Promise<Run> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      [
        join(BIN, "maia-node.mjs"),
        "remote",
        "install",
        "--local",
        "--release",
        release,
        "--node-runtime",
        process.execPath,
        "--root",
        join(home.home, ".maia"),
        "--profile",
        "log-check",
        ...flags,
      ],
      { env: home.environment },
      (error, stdout, stderr) => {
        resolve({
          code: typeof error?.code === "number" ? error.code : 0,
          stderr,
          stdout,
        });
      },
    );
  });

describe("the built remote command's streams", () => {
  it("keeps stdout empty and stderr one failure document in --json mode, with no log lines", async () => {
    const run = await install("--json");

    expect(run.code).not.toBe(0);
    expect(run.stdout).toBe("");
    const lines = run.stderr.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      error: { code: "blocked" },
      ok: false,
    });
    expect(run.stderr).not.toContain("step=");
  });

  it("writes each step with a UTC time to stderr in text mode, and nothing to stdout", async () => {
    const run = await install();

    expect(run.stdout).toBe("");
    const steps = run.stderr
      .split("\n")
      .filter((line) => line.includes("step="))
      .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /u, ""));
    expect(steps).toEqual([
      "step=probe state=start",
      expect.stringMatching(/^step=probe state=ok ms=\d+$/u),
    ]);
    expect(run.stderr).toMatch(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z step=probe state=start$/mu,
    );
  });
});
