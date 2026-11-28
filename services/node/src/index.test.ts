import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import { NODE_BUNDLE_FILES } from "./bundle/index.js";
import { type NodeCliIo, runNodeCli } from "./index.js";
import { uncachedNodeHome } from "./testing/built-node-environment.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../dist/bin/maia-node.mjs", import.meta.url),
);
const PROCESS_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: NodeCliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

const execute = (
  arguments_: readonly string[],
  capture: ReturnType<typeof createIo>,
) =>
  Effect.runSync(
    runNodeCli(arguments_, {
      io: capture.io,
      version: "0.0.0",
    }),
  );

// The tests start the built Node with its compile cache off, so none writes to
// the real state folder.
const uncachedHome = uncachedNodeHome();
const UNCACHED_ENVIRONMENT = uncachedHome.environment;

afterAll(uncachedHome.remove);

describe("maia-node CLI", () => {
  it("prints truthful help for the implemented desktop mode", () => {
    const capture = createIo();

    expect(execute(["--help"], capture)).toBe(0);
    expect(capture.stdout.join("")).toMatch(/desktop-local node sidecar/u);
    expect(capture.stdout.join("")).toMatch(/SSH stdio\s+bridge/u);
    expect(capture.stdout.join("")).toMatch(/remote install\s+--local/u);
    expect(capture.stdout.join("")).toMatch(/planned and unavailable/u);
    expect(capture.stderr).toEqual([]);
  });

  it("prints stable JSON help and version results", () => {
    const help = createIo();
    const version = createIo();

    expect(execute(["help", "--json"], help)).toBe(0);
    expect(JSON.parse(help.stdout.join(""))).toMatchObject({
      ok: true,
      result: { command: "help", name: "maia-node", version: "0.0.0" },
    });
    expect(execute(["--json", "--version"], version)).toBe(0);
    expect(JSON.parse(version.stdout.join(""))).toEqual({
      ok: true,
      result: { command: "version", name: "maia-node", version: "0.0.0" },
    });
  });

  it("rejects unavailable modes and malformed arguments", () => {
    const background = createIo();
    const serve = createIo();
    const duplicate = createIo();

    expect(execute(["--background", "--json"], background)).toBe(64);
    expect(JSON.parse(background.stderr.join(""))).toMatchObject({
      error: { code: "invalid_argument" },
      ok: false,
    });
    expect(execute(["serve", "--json"], serve)).toBe(64);
    expect(JSON.parse(serve.stderr.join(""))).toMatchObject({
      error: { code: "command_not_implemented" },
      ok: false,
    });
    expect(execute(["--json", "--json"], duplicate)).toBe(64);
  });

  it("bounds and terminal-sanitizes arguments", () => {
    const control = createIo();
    const count = createIo();
    const length = createIo();

    expect(execute(["\u001B[31mcommand"], control)).toBe(64);
    expect(control.stderr.join("")).not.toContain("\u001B");
    expect(
      execute(
        Array.from({ length: 9 }, () => "help"),
        count,
      ),
    ).toBe(64);
    expect(count.stderr.join("")).toMatch(/At most 8 arguments/u);
    expect(execute(["x".repeat(257), "--json"], length)).toBe(64);
  });

  it("runs the built binary for version and unavailable commands", () => {
    const version = spawnSync(
      process.execPath,
      [NODE_BIN_PATH, "--json", "--version"],
      {
        encoding: "utf8",
        env: UNCACHED_ENVIRONMENT,
        maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
        timeout: PROCESS_DEADLINE_MS,
      },
    );
    const planned = spawnSync(
      process.execPath,
      [NODE_BIN_PATH, "serve", "--json"],
      {
        encoding: "utf8",
        env: UNCACHED_ENVIRONMENT,
        maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
        timeout: PROCESS_DEADLINE_MS,
      },
    );

    expect(version.error).toBeUndefined();
    expect(version.signal).toBeNull();
    expect(version.status).toBe(0);
    expect(version.stderr).toBe("");
    expect(JSON.parse(version.stdout)).toMatchObject({
      ok: true,
      result: { command: "version", name: "maia-node" },
    });
    expect(planned.status).toBe(64);
    expect(planned.error).toBeUndefined();
    expect(planned.signal).toBeNull();
    expect(JSON.parse(planned.stderr)).toMatchObject({
      error: { code: "command_not_implemented" },
      ok: false,
    });
  });

  it("runs as a standalone executable without package metadata or dependencies", async () => {
    const stage = await mkdtemp(join(tmpdir(), "maia-node-artifact-"));
    const executable = join(stage, "maia-node.mjs");
    try {
      await copyFile(NODE_BIN_PATH, executable);
      await copyFile(
        join(dirname(NODE_BIN_PATH), NODE_BUNDLE_FILES.main),
        join(stage, NODE_BUNDLE_FILES.main),
      );
      const result = spawnSync(
        process.execPath,
        [executable, "--json", "--version"],
        {
          cwd: stage,
          encoding: "utf8",
          env: UNCACHED_ENVIRONMENT,
          maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
          timeout: PROCESS_DEADLINE_MS,
        },
      );

      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        ok: true,
        result: { command: "version", name: "maia-node", version: "0.0.0" },
      });
    } finally {
      await rm(stage, { force: true, recursive: true });
    }
  });

  it("rejects a Node runtime other than the embedded exact version", async () => {
    const stage = await mkdtemp(join(tmpdir(), "maia-node-runtime-"));
    const preload = join(stage, "unsupported-node.mjs");
    try {
      await writeFile(
        preload,
        'Object.defineProperty(process.versions, "node", { value: "24.18.0" });\n',
      );
      const result = spawnSync(
        process.execPath,
        ["--import", preload, NODE_BIN_PATH, "--json", "--version"],
        {
          cwd: stage,
          encoding: "utf8",
          env: UNCACHED_ENVIRONMENT,
          maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
          timeout: PROCESS_DEADLINE_MS,
        },
      );

      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).toBe(69);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(
        "Maia Node requires Node 24.22.1; received 24.18.0.\n",
      );
    } finally {
      await rm(stage, { force: true, recursive: true });
    }
  });
});
