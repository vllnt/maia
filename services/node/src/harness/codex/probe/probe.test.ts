import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Duration, Effect, Schedule } from "effect";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../../../runtime/process/resource/index.js";
import {
  codexInitializeRequest,
  codexProbePolicy,
  isCodexProbePlatformSupported,
} from "../transport/index.js";

import { makeCodexProbe } from "./probe.js";

const DRIVER_SOURCE = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const [mode, fixturePath] = process.argv.slice(2);
if (process.env.MAIA_NODE_TEST_SENTINEL_SECRET !== undefined) process.exit(6);
if (mode === "cwd" && process.cwd() !== fixturePath) process.exit(7);
if (mode === "incomplete-utf8-eof") {
  process.stdout.write(Buffer.from([0xc3]), () => process.exit(1));
} else if (mode === "malformed-final-record-eof") {
  process.stdout.write("{invalid-json", () => process.exit(1));
} else if (mode === "malformed") {
  process.stdout.write("{invalid-json\\n");
  setInterval(() => undefined, 1000);
} else if (mode === "overflow") {
  process.stdout.write(Buffer.alloc(70 * 1024, "x"));
  setInterval(() => undefined, 1000);
} else if (mode === "early-exit") {
  process.exit(1);
} else if (mode === "hang") {
  const grandchild = spawn(process.execPath, ["--eval", "setInterval(() => undefined, 1000)"], { stdio: ["ignore", process.stdout, "ignore"] });
  writeFileSync(fixturePath, JSON.stringify([process.pid, grandchild.pid]));
  setInterval(() => undefined, 1000);
} else if (mode === "unterminated-json-eof") {
  const response = { id: 0, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.147.0 (test)" } };
  process.stdout.write(JSON.stringify(response), () => process.exit(1));
} else {
  let buffer = "";
  let initialized = false;
  let replied = false;
  let responseFlushed = false;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split("\\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const value = JSON.parse(line);
      if (value.method === "initialized") {
        if (!responseFlushed) process.exit(5);
        initialized = true;
        continue;
      }
      if (value.method === "account/read") {
        if (!initialized || value.params?.refreshToken !== false) process.exit(8);
        process.stdout.write(JSON.stringify({ id: 1, result: { account: null, requiresOpenaiAuth: true } }) + "\\n");
        continue;
      }
      if (value.method !== "initialize" || replied) continue;
      replied = true;
      const version = mode === "unsupported" ? "0.146.0" : mode === "unsupported-148" ? "0.148.0" : "0.147.0";
      const userAgent = mode === "official-ua" ? "maia_node/0.147.0 (Mac OS 15.6.0; arm64) unknown (maia_node; 0.0.0)" : "maia_node/" + version + " (test)";
      const response = { id: 0, result: { codexHome: mode === "unicode" ? "/private/codéx" : "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent } };
      if (mode === "excess") response.unexpected = true;
      const encoded = Buffer.from(JSON.stringify(response) + "\\n");
      if (mode === "unicode") {
        const boundary = encoded.indexOf(Buffer.from("é")) + 1;
        process.stdout.write(encoded.subarray(0, boundary));
        setImmediate(() => process.stdout.write(encoded.subarray(boundary), () => { responseFlushed = true; }));
      } else {
        const reply = () => process.stdout.write(encoded, () => { responseFlushed = true; });
        if (mode === "slow") setTimeout(reply, Number(fixturePath));
        else reply();
      }
    }
  });
}
`;

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-probe-")),
  );
  driverPath = join(directory, "driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

const hangFixtureFiles = new Set<string>();

/** Names a hang fixture's process-id file and registers it for teardown. */
const hangFixturePath = (name: string): string => {
  const path = join(directory, name);
  hangFixtureFiles.add(path);
  return path;
};

const isIntegerArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((item) => Number.isInteger(item));

/** The `[leader, grandchild]` identifiers the hang fixture writes once both run. */
const readProcessIds = async (path: string): Promise<readonly number[]> => {
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isIntegerArray(value)) {
    throw new TypeError("The process fixture returned invalid identifiers.");
  }
  return value;
};

const isNoSuchProcess = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ESRCH";

/**
 * Signals the fixture's process group with the real `kill`, whatever the
 * manager under test did. The leader spawns detached, so it leads the group and
 * its grandchild shares it: one signal reaches both even after the leader has
 * exited. A live member keeps the group id reserved, so the signal cannot
 * reach an unrelated process that reused the leader's identifier.
 */
const killFixtureGroup = (leader: number): void => {
  try {
    process.kill(-leader, "SIGKILL");
  } catch (error) {
    if (!isNoSuchProcess(error)) throw error;
  }
};

/**
 * `ps` reports an exited orphan that nothing has reaped yet as `Z`, which
 * signal zero cannot tell apart from a running process.
 */
const isRunning = (processId: number): boolean => {
  const result = spawnSync("ps", ["-o", "stat=", "-p", String(processId)], {
    encoding: "utf8",
  });
  if (result.error !== undefined) throw result.error;
  const state = result.stdout.trim();
  return state !== "" && !state.startsWith("Z");
};

/** SIGKILL is certain but not instant: poll, bounded as a hang guard. */
const runningAmong = (processIds: readonly number[]) =>
  Effect.sync(() => processIds.filter(isRunning)).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(25)),
      times: 200,
      until: (running) => running.length === 0,
    }),
  );

/**
 * Kills every registered fixture tree and returns the processes still running.
 * A fixture whose file is missing fails here, because nothing shows that its
 * descendant died.
 */
const reapHangFixtures = async (): Promise<readonly number[]> => {
  if (process.platform === "win32") return [];
  const paths = [...hangFixtureFiles];
  hangFixtureFiles.clear();
  const trees = await Promise.all(paths.map(readProcessIds));
  trees.forEach(([leader]) => {
    if (leader !== undefined) killFixtureGroup(leader);
  });
  return await Effect.runPromise(runningAmong(trees.flat()));
};

afterEach(async () => {
  expect(await reapHangFixtures()).toEqual([]);
});

const runProbe = (mode: string, ...arguments_: readonly string[]) =>
  Effect.runPromise(
    makeCodexProbe(makeTestProcessResourceManager().manager, {
      commandId: `command_probe_${mode}`,
      executable: process.execPath,
      prefixArguments: [driverPath, mode, ...arguments_],
      testAllowUnsupportedPlatform: true,
      version: "0.0.0-test",
      workingDirectory: directory,
    }),
  );

describe("Codex App Server probe", () => {
  it("keeps Windows unsupported until lifetime tree ownership is available", () => {
    expect(isCodexProbePlatformSupported("win32")).toBe(false);
    expect(isCodexProbePlatformSupported("darwin")).toBe(true);
    expect(isCodexProbePlatformSupported("linux")).toBe(true);
  });

  it.runIf(process.platform === "win32")(
    "returns the product platform limitation without spawning a runtime",
    async () => {
      const result = await Effect.runPromise(
        makeCodexProbe(makeTestProcessResourceManager().manager, {
          commandId: "command_probe_platform",
          executable: `maia-codex-missing-${randomUUID()}`,
          version: "0.0.0-test",
          workingDirectory: directory,
        }),
      );
      expect(result).toMatchObject({
        reason: "platform_unsupported",
        status: "incompatible",
      });
    },
  );

  it("omits capabilities from the probe initialize request", () => {
    expect(JSON.parse(codexInitializeRequest("0.0.0-test"))).toEqual({
      id: 0,
      method: "initialize",
      params: {
        clientInfo: {
          name: "maia_node",
          title: "Maia Node",
          version: "0.0.0-test",
        },
      },
    });
  });

  it("performs a bounded initialize and account-read handshake", async () => {
    const result = await runProbe("ready");

    expect(result).toMatchObject({
      adapter: "codex-app-server",
      executableVersion: codexProbePolicy.supportedExecutableVersion,
      method: "runtime.probe",
      platform: { family: "unix", os: "macos" },
      runtime: "codex",
      schemaVersion: 1,
      status: "ready",
      transport: "stdio-jsonl",
    });
    if (result.status !== "ready") throw new Error("Expected a ready probe.");
    expect(result.handshakeMilliseconds).toBeLessThanOrEqual(2000);
  });

  it("times the handshake without the process tree's release", async () => {
    const { manager } = makeTestProcessResourceManager();
    // A tree whose release takes the helper's whole cleanup wait.
    const slowRelease: ProcessResourceManagerService = {
      ...manager,
      spawn: (request) =>
        manager
          .spawn(request)
          .pipe(
            Effect.tap(() =>
              Effect.addFinalizer(() =>
                Effect.sleep(processResourcePolicy.hostCleanupWaitMilliseconds),
              ),
            ),
          ),
    };
    const result = await Effect.runPromise(
      makeCodexProbe(slowRelease, {
        commandId: "command_probe_slow_release",
        executable: process.execPath,
        prefixArguments: [driverPath, "slow", "1500"],
        testAllowUnsupportedPlatform: true,
        version: "0.0.0-test",
        workingDirectory: directory,
      }),
    );

    if (result.status !== "ready") throw new Error("Expected a ready probe.");
    expect(result.handshakeMilliseconds).toBeGreaterThanOrEqual(1500);
    expect(result.handshakeMilliseconds).toBeLessThan(
      processResourcePolicy.hostCleanupWaitMilliseconds,
    );
  }, 10_000);

  it("reports a missing executable without leaking process authority", async () => {
    const missing = await Effect.runPromise(
      makeCodexProbe(makeTestProcessResourceManager().manager, {
        commandId: "command_probe_missing",
        executable: `maia-codex-missing-${randomUUID()}`,
        testAllowUnsupportedPlatform: true,
        version: "0.0.0-test",
        workingDirectory: directory,
      }),
    );
    expect(missing).toMatchObject({
      reason: "executable_not_found",
      status: "unavailable",
    });
  });

  it("rejects an unsupported version reported by the handshake", async () => {
    const unsupported = await runProbe("unsupported");
    expect(unsupported).toMatchObject({
      executableVersion: "0.146.0",
      reason: "unsupported_version",
      status: "incompatible",
    });
  });

  it("rejects an official-shaped 0.148 userAgent as unsupported", async () => {
    const unsupported = await runProbe("unsupported-148");
    expect(unsupported).toMatchObject({
      executableVersion: "0.148.0",
      reason: "unsupported_version",
      status: "incompatible",
    });
  });

  it("accepts the official-shaped 0.147 userAgent", async () => {
    const result = await runProbe("official-ua");
    expect(result).toMatchObject({
      executableVersion: "0.147.0",
      status: "ready",
    });
  });

  it("rejects malformed handshake output", async () => {
    const malformed = await runProbe("malformed");
    expect(malformed).toMatchObject({
      reason: "protocol_invalid",
      status: "incompatible",
    });
  });

  it.each([
    "incomplete-utf8-eof",
    "malformed-final-record-eof",
    "unterminated-json-eof",
  ])("rejects malformed JSONL EOF mode %s", async (mode) => {
    const result = await runProbe(mode);
    expect(result).toMatchObject({
      reason: "protocol_invalid",
      status: "incompatible",
    });
  });

  it("rejects excess initialize response fields", async () => {
    const result = await runProbe("excess");
    expect(result).toMatchObject({
      reason: "protocol_invalid",
      status: "incompatible",
    });
  });

  it("rejects oversized handshake output", async () => {
    const overflow = await runProbe("overflow");
    expect(overflow).toMatchObject({
      reason: "protocol_invalid",
      status: "incompatible",
    });
  });

  it.runIf(process.platform !== "win32")(
    "contains a child that closes while the handshake is being written",
    async () => {
      const result = await runProbe("early-exit");
      expect(result).toMatchObject({
        reason: "handshake_failed",
        status: "incompatible",
      });
    },
  );

  it("decodes a multibyte initialize response split across chunks", async () => {
    const result = await runProbe("unicode");
    expect(result).toMatchObject({
      executableVersion: "0.147.0",
      status: "ready",
    });
  });

  it("sends initialized only after the initialize response", async () => {
    const result = await runProbe("ordering");
    expect(result.status).toBe("ready");
  });

  it("uses a neutral working directory and excludes ambient node secrets", async () => {
    process.env.MAIA_NODE_TEST_SENTINEL_SECRET = "do-not-forward";
    try {
      const result = await runProbe("cwd", directory);
      expect(result.status).toBe("ready");
    } finally {
      delete process.env.MAIA_NODE_TEST_SENTINEL_SECRET;
    }
  });

  it("owns and reaps a timed-out process tree", async () => {
    const processIdsPath = hangFixturePath("processes.json");
    const result = await runProbe("hang", processIdsPath);
    const processIds = await readProcessIds(processIdsPath);

    expect(result).toMatchObject({
      reason: "handshake_failed",
      status: "incompatible",
    });
    expect(processIds).toHaveLength(2);
    // The grandchild inherits the leader's stdout, so the leader's bounded
    // close cannot complete until the descendant has terminated and released
    // the pipe. Teardown then counts the survivors with `ps`, which names the
    // Linux zombies that keep their PID and that signal zero cannot exclude.
  }, 10_000);

  it.runIf(process.platform !== "win32")(
    "does not hide process-tree cleanup failure behind the probe timeout",
    async () => {
      await expect(
        Effect.runPromise(
          makeCodexProbe(
            makeTestProcessResourceManager({
              killProcessGroup: () => {
                const error = new Error("injected kill failure") as Error & {
                  code: string;
                };
                error.code = "EACCES";
                throw error;
              },
              reportUnknownCleanup: true,
            }).manager,
            {
              commandId: "command_probe_cleanup_failure",
              executable: process.execPath,
              handleCleanupFailure: () => Effect.void,
              prefixArguments: [
                driverPath,
                "hang",
                hangFixturePath("cleanup-failure-processes.json"),
              ],
              testAllowUnsupportedPlatform: true,
              version: "0.0.0-test",
              workingDirectory: directory,
            },
          ),
        ),
      ).rejects.toMatchObject({ code: "resource_cleanup_failed" });
    },
    10_000,
  );
});
