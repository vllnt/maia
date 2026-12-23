import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { makeNodeRuntimeError } from "../../../errors/index.js";
import {
  hasAuthorizedSpawn,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
} from "../contract/index.js";

import {
  authorizeCooperativeCodexTestLaunch,
  cooperativeTestBaseLaunchTargets,
  makeCooperativeTestLaunchAdmission,
} from "./test-runtime-layer.js";
import { makeTestProcessResourceManager } from "./testing.js";

// A hang guard: the tests spawn Node and hash its 127 MB executable, up to
// 2.8 s idle on Linux.
vi.setConfig({ testTimeout: 30_000 });

const request = (
  workingDirectory: string,
  driver: string,
): ProcessResourceLaunchRequest => ({
  arguments_: [driver],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_test", kind: "codex-probe" },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory,
});

const executableDigest = async (): Promise<string> =>
  createHash("sha256")
    .update(await readFile(process.execPath))
    .digest("hex");

const authorization = (
  sha256: string,
  events: string[],
): ProcessLaunchAuthorization => ({
  codex: {
    authorizationRevision: "authorization_test",
    fenceId: "fence_test",
    onLaunchFailed: (reason) =>
      Effect.sync(() => {
        events.push(`launch:${reason}`);
      }),
    onPreparedToStart: (treeId) =>
      Effect.sync(() => {
        events.push(`prepared:${treeId}`);
      }),
    onTreeSettled: (reason) =>
      Effect.sync(() => {
        events.push(`settled:${reason}`);
      }),
    permitId: "permit_test",
    policy: {
      adapterVersion: "codex-test",
      sandboxPolicyRevision: "sandbox-test",
      vouchPolicyRevision: "vouch-test",
    },
    vouchTarget: {
      adapter: "codex",
      adapterVersion: "codex-test",
      executablePath: process.execPath,
      ownerKinds: ["codex-probe", "codex-session"],
      sandboxPolicyRevision: "sandbox-test",
      sha256,
      vouchPolicyRevision: "vouch-test",
    },
  },
});

describe.skipIf(process.platform === "win32")(
  "cooperative test process launch admission",
  () => {
    it("keeps /bin/zsh a darwin-only cooperative launch target", () => {
      expect(
        cooperativeTestBaseLaunchTargets("linux").map(
          (target) => target.executablePath,
        ),
      ).toEqual(["/usr/bin/git"]);
      expect(
        cooperativeTestBaseLaunchTargets("darwin").map(
          (target) => target.executablePath,
        ),
      ).toEqual(["/usr/bin/git", "/bin/zsh"]);
    });

    it("admits a non-executable pinned driver only as Node's exact first argument", async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-test-admission-"));
      const driver = join(root, "codex-driver.mjs");
      const otherDriver = join(root, "other-driver.mjs");
      try {
        await writeFile(driver, "process.exit(0);\n", { mode: 0o600 });
        await writeFile(otherDriver, "process.exit(1);\n", { mode: 0o600 });
        await expect(access(driver, constants.X_OK)).rejects.toBeDefined();

        const admit = await Effect.runPromise(
          makeCooperativeTestLaunchAdmission(root, { codexDriver: driver }),
        );
        await expect(
          Effect.runPromise(admit(request(root, driver))),
        ).resolves.toMatchObject({
          arguments_: [driver],
          executable: process.execPath,
          owner: { kind: "codex-probe" },
        });

        const mismatched = await Effect.runPromise(
          Effect.result(admit(request(root, otherDriver))),
        );
        expect(mismatched).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "transport_failed",
            message: "The test process target is not admitted.",
          },
        });

        await chmod(driver, 0o622);
        const unsafe = await Effect.runPromise(
          Effect.result(admit(request(root, driver))),
        );
        expect(unsafe).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "transport_failed",
            message: "The test process target is not admitted.",
          },
        });
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    });

    it("reserves cooperative capacity atomically before asynchronous admission", async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-test-capacity-"));
      const driver = join(root, "codex-driver.mjs");
      try {
        await writeFile(driver, "setTimeout(() => {}, 60_000);\n", {
          mode: 0o600,
        });
        const admitRequest = await Effect.runPromise(
          makeCooperativeTestLaunchAdmission(root, { codexDriver: driver }),
        );
        const fixture = makeTestProcessResourceManager({
          admitRequest,
          maximumActiveProcesses: 1,
        });
        const saturated = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              yield* fixture.manager.spawn(request(root, driver));
              return yield* Effect.result(
                fixture.manager.spawn(request(root, driver)),
              );
            }),
          ),
        );
        expect(saturated).toMatchObject({
          _tag: "Failure",
          failure: { code: "saturated", retryable: true },
        });
        expect(fixture.processes.size).toBe(0);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    });

    it("accepts only digest-bound Codex authority and settles its test permit once", async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-test-authorized-"));
      const driver = join(root, "codex-driver.mjs");
      const events: string[] = [];
      try {
        await writeFile(driver, "process.exit(0);\n", { mode: 0o600 });
        const admitRequest = await Effect.runPromise(
          makeCooperativeTestLaunchAdmission(root, { codexDriver: driver }),
        );
        const fixture = makeTestProcessResourceManager({
          admitRequest,
          authorizeRequest: authorizeCooperativeCodexTestLaunch,
          maximumActiveProcesses: 1,
        });
        const manager = fixture.manager;
        expect(hasAuthorizedSpawn(manager)).toBe(true);
        if (!hasAuthorizedSpawn(manager)) {
          throw new Error("Expected private test authorization support.");
        }
        const digest = await executableDigest();
        const launch = request(root, driver);
        const accepted = authorization(digest, events);
        const exit = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const process_ = yield* manager[
                processResourceManagerAuthorizedSpawn
              ](launch, accepted);
              return yield* process_.exit;
            }),
          ),
        );
        expect(exit).toMatchObject({ code: 0, state: "exited" });
        expect(events[0]).toMatch(/^prepared:test-authorized-tree-\d+$/u);
        expect(events).toContain("settled:completed");
        expect(events.filter((event) => event.startsWith("settled:"))).toEqual([
          "settled:completed",
        ]);
        expect(fixture.processes.size).toBe(0);

        const rejected = await Effect.runPromise(
          Effect.result(
            Effect.scoped(
              manager[processResourceManagerAuthorizedSpawn](
                launch,
                authorization("0".repeat(64), []),
              ),
            ),
          ),
        );
        expect(rejected).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "transport_failed",
            message: "The cooperative test authorization is invalid.",
          },
        });
        expect(fixture.processes.size).toBe(0);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    });

    it("revalidates cooperative Codex authority before starting the child", async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-test-prestart-"));
      const driver = join(root, "codex-driver.mjs");
      const events: string[] = [];
      try {
        await writeFile(
          driver,
          'require("node:fs").writeFileSync("started", "1");\n',
          {
            mode: 0o600,
          },
        );
        const admitRequest = await Effect.runPromise(
          makeCooperativeTestLaunchAdmission(root, { codexDriver: driver }),
        );
        const fixture = makeTestProcessResourceManager({
          admitRequest,
          authorizeRequest: authorizeCooperativeCodexTestLaunch,
          maximumActiveProcesses: 1,
        });
        const manager = fixture.manager;
        if (!hasAuthorizedSpawn(manager)) {
          throw new Error("Expected private test authorization support.");
        }
        const accepted = authorization(await executableDigest(), events);
        if (accepted.codex === undefined) {
          throw new Error("Expected Codex test authorization.");
        }
        const denied: ProcessLaunchAuthorization = {
          codex: {
            ...accepted.codex,
            onPreparedToStart: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "transport_failed",
                  "The cooperative test authorization is invalid.",
                ),
              ),
          },
        };
        const result = await Effect.runPromise(
          Effect.result(
            Effect.scoped(
              manager[processResourceManagerAuthorizedSpawn](
                request(root, driver),
                denied,
              ),
            ),
          ),
        );
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "transport_failed",
            message: "The cooperative test authorization is invalid.",
          },
        });
        expect(events).toEqual(["settled:failed"]);
        expect(fixture.processes.size).toBe(0);
        await expect(access(join(root, "started"))).rejects.toBeDefined();
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    });
  },
);
