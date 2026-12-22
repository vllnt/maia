import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeRelease } from "../../testing/release.ts";
import { writeState } from "../state/index.ts";

const SWAP = join(import.meta.dirname, "swap-main.ts");
const FRONT = join(import.meta.dirname, "../state/proxy-main.ts");

type Ended = {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};

/** The environment of a spawned program: this process's own, then the given pairs on top. */
const settings = (
  ...pairs: readonly (readonly [string, string])[]
): NodeJS.ProcessEnv => ({ ...process.env, ...Object.fromEntries(pairs) });

/** Runs a program of this folder as its own process, as a unit or the updater would. */
const spawn = (
  program: string,
  argv: string[],
  environment: NodeJS.ProcessEnv,
): Promise<Ended> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      [program, ...argv],
      {
        env: environment,
        timeout: 30_000,
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : Number(error.code ?? 1);
        resolve({ code, stderr, stdout });
      },
    );
  });

describe("the maia-web-swap process", () => {
  let scratch = "";
  let state = "";

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "maia-web-main-"));
    state = join(scratch, "state");
  });

  afterEach(async () => {
    await rm(scratch, { force: true, recursive: true });
  });

  it("ends with 2 and prints nothing on standard output for bad arguments", async () => {
    const ended = await spawn(SWAP, [], settings(["MAIA_WEB_STATE", state]));
    expect(ended).toMatchObject({ code: 2, stdout: "" });
    expect(ended.stderr).toContain("usage: maia-web-swap");
  });

  it("ends with 2 for a state folder that is not absolute", async () => {
    const ended = await spawn(
      SWAP,
      ["--status"],
      settings(["MAIA_WEB_STATE", "state"]),
    );
    expect(ended).toMatchObject({ code: 2, stdout: "" });
  });

  it("prints the live colour for --status without touching systemd", async () => {
    const empty = await spawn(
      SWAP,
      ["--status"],
      settings(["MAIA_WEB_STATE", state]),
    );
    expect(empty).toMatchObject({
      code: 0,
      stdout: "version=\ncolor=\nprevious=\n",
    });
    await Effect.runPromise(
      writeState(join(state, "upstream.json"), {
        color: "green",
        previous: "/releases/one",
        release: "/releases/two",
        version: "2.0.0",
      }),
    );
    const live = await spawn(
      SWAP,
      ["--status"],
      settings(["MAIA_WEB_STATE", state]),
    );
    expect(live).toMatchObject({
      code: 0,
      stdout: "version=2.0.0\ncolor=green\nprevious=/releases/one\n",
    });
  });

  it("ends with 1 for a folder that is not a release, before it calls systemctl", async () => {
    const ended = await spawn(
      SWAP,
      [join(scratch, "missing")],
      settings(["MAIA_WEB_STATE", state]),
    );
    expect(ended).toMatchObject({ code: 1, stdout: "" });
  });

  it("ends with 1 and leaves the old state when systemctl is missing", async () => {
    const release = await makeRelease(join(scratch, "one"), "1.0.0");
    const ended = await spawn(
      SWAP,
      [release],
      settings(["MAIA_WEB_STATE", state], ["PATH", scratch]),
    );
    expect(ended.code).toBe(1);
    expect(ended.stdout).toBe("");
    const status = await spawn(
      SWAP,
      ["--status"],
      settings(["MAIA_WEB_STATE", state]),
    );
    expect(status.stdout).toBe("version=\ncolor=\nprevious=\n");
  });
});

describe("the maia-web-front process", () => {
  it("ends with 78 and names the missing setting when the Node's port is not set", async () => {
    const ended = await spawn(FRONT, [], settings(["MAIA_WEB_NODE_PORT", ""]));
    expect(ended.code).toBe(78);
    expect(ended.stderr).toContain("MAIA_WEB_NODE_PORT");
  });

  it("ends with 78 for a Node port outside 1024 to 65535", async () => {
    const ended = await spawn(
      FRONT,
      [],
      settings(["MAIA_WEB_NODE_PORT", "80"]),
    );
    expect(ended.code).toBe(78);
  });
});
