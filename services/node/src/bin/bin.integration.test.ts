import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const DEADLINE_MS = 20_000;

let child: ChildProcess | undefined;
let home: string | undefined;

/** The first line a Node writes on standard output: its readiness record. */
const readReadiness = (node: ChildProcess): Promise<string> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("The Node was not ready before its deadline."));
    }, DEADLINE_MS);
    node.stdout?.once("data", (chunk: Buffer) => {
      clearTimeout(timer);
      resolve(chunk.toString("utf8").split("\n")[0] ?? "");
    });
    node.once("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(`The Node exited with ${String(code)} before it was ready.`),
      );
    });
  });

const stop = (node: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (node.exitCode !== null || node.signalCode !== null) {
      resolve();
      return;
    }
    node.once("exit", () => {
      resolve();
    });
    node.kill("SIGTERM");
  });

afterEach(async () => {
  if (child !== undefined) await stop(child);
  if (home !== undefined) await rm(home, { force: true, recursive: true });
  child = undefined;
  home = undefined;
});

describe("a run with nothing in the environment but HOME and PATH", () => {
  it.each([
    { profile: "default", selectProfile: [], start: [] },
    { profile: "default", selectProfile: [], start: ["--desktop"] },
    {
      profile: "work",
      selectProfile: ["--profile", "work"],
      start: ["--profile", "work"],
    },
  ])(
    "started with $start, the Node answers the CLI and warns of no deprecated variable",
    async ({ profile, selectProfile, start }) => {
      home = await mkdtemp(join(tmpdir(), "m-"));
      const environment = { ["HOME"]: home, ["PATH"]: process.env.PATH ?? "" };
      child = spawn(process.execPath, [NODE_BIN_PATH, ...start, "--json"], {
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      const ready = JSON.parse(await readReadiness(child)) as unknown;
      expect(ready).toMatchObject({
        kind: "maia.node-api.ready",
        lifecycle: "ready",
        profile,
      });

      const status = spawnSync(
        process.execPath,
        [CLI_BIN_PATH, ...selectProfile, "status", "--json"],
        {
          encoding: "utf8",
          env: environment,
          timeout: DEADLINE_MS,
        },
      );
      expect(status.error).toBeUndefined();
      expect(status.status).toBe(0);
      expect(JSON.parse(status.stdout) as unknown).toMatchObject({
        ok: true,
        result: {
          admissionCaps: {
            defaultAccountSessions: 2,
            maximumActiveSessions: 8,
          },
          hostAuthority: "disabled",
          lifecycle: "ready",
        },
      });
      expect(status.stderr).toBe("");
      expect(stderr).not.toContain("deprecated");
    },
    60_000,
  );
});
