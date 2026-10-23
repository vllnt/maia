import { createHash } from "node:crypto";
import { access, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ProcessResourceLaunchRequest } from "./contract/index.js";
import { PROCESS_HOST_PROTOCOL_VERSION } from "./native-host/protocol/index.js";
import { makePosixSourceCandidateLayer } from "./posix-source-candidate-layer.js";
import { ProcessResourceManager } from "./service.js";

const describeDarwinArm64 =
  process.platform === "darwin" && process.arch === "arm64"
    ? describe
    : describe.skip;

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const launchRequest = (marker: string): ProcessResourceLaunchRequest => ({
  arguments_: [
    "--eval",
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "started")`,
  ],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_h2", kind: "codex-probe" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: process.cwd(),
});

const makeFixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-darwin-h2-"));
  const helperPath = join(root, "maia-process-host-darwin-arm64");
  const helperMarker = join(root, "helper-started.txt");
  const helperSource = `#!/bin/sh\ntouch ${JSON.stringify(helperMarker)}\nexit 99\n`;
  const nodeExecutablePath = join(root, "maia-node.mjs");
  await Promise.all([
    writeFile(helperPath, helperSource, { mode: 0o700 }),
    writeFile(nodeExecutablePath, "// fixture\n", { mode: 0o600 }),
  ]);
  await chmod(helperPath, 0o700);
  return {
    helperMarker,
    identity: {
      basename: "maia-process-host-darwin-arm64",
      protocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
      sha256: createHash("sha256").update(helperSource).digest("hex"),
      targetTriple: "darwin-arm64" as const,
    },
    nodeExecutablePath,
    root,
  };
};

describeDarwinArm64("Darwin H2 process-resource source candidate", () => {
  it("verifies the helper and denies a non-Git target before helper launch", async () => {
    const fixture = await makeFixture();
    const productMarker = join(fixture.root, "product-started.txt");
    try {
      const layer = makePosixSourceCandidateLayer({
        identity: fixture.identity,
        nodeExecutablePath: fixture.nodeExecutablePath,
      });
      const observed = await Effect.runPromise(
        Effect.scoped(
          ProcessResourceManager.use((manager) =>
            Effect.gen(function* () {
              const health = yield* manager.health;
              const launch = yield* Effect.result(
                Effect.scoped(manager.spawn(launchRequest(productMarker))),
              );
              return {
                activeCount: yield* manager.activeCount,
                health,
                launch,
              };
            }),
          ),
        ).pipe(Effect.provide(layer)),
      );

      expect(observed.health.capability).toEqual({
        hardLimitEnforcement: "unavailable",
        metricSampling: "host_sampled",
        mode: "macos_cooperative",
        observedPressureTermination: "disabled",
        releaseQualified: false,
        sourceCandidate: true,
      });
      expect(observed.launch).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "transport_failed",
        },
      });
      if (observed.launch._tag === "Failure") {
        expect(observed.launch.failure.message).toBe(
          "The requested executable is not admitted by the vouch policy.",
        );
      }
      expect(observed.activeCount).toBe(0);
      expect(await exists(productMarker)).toBe(false);
      expect(await exists(fixture.helperMarker)).toBe(false);
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it("admits /usr/bin/security for the secret-store owner in its fixed envelope and nothing else", async () => {
    const fixture = await makeFixture();
    const secretStoreOwner = {
      commandId: "secret_store_0f8b2c64-5d1e-4a37-9c02-6b7e8d9a1c35",
      kind: "secret-store",
    } as const;
    const securityRequest = (
      owner: ProcessResourceLaunchRequest["owner"],
      override: Partial<ProcessResourceLaunchRequest> = {},
    ): ProcessResourceLaunchRequest => ({
      ...launchRequest(join(fixture.root, "unused")),
      arguments_: ["-i"],
      environment: {},
      executable: "/usr/bin/security",
      owner,
      standardInput: "pipe",
      workingDirectory: "/",
      ...override,
    });
    try {
      const layer = makePosixSourceCandidateLayer({
        identity: fixture.identity,
        nodeExecutablePath: fixture.nodeExecutablePath,
      });
      const observed = await Effect.runPromise(
        Effect.scoped(
          ProcessResourceManager.use((manager) =>
            Effect.gen(function* () {
              const attempt = (
                owner: ProcessResourceLaunchRequest["owner"],
                override: Partial<ProcessResourceLaunchRequest> = {},
              ) =>
                Effect.result(
                  Effect.scoped(
                    manager.spawn(securityRequest(owner, override)),
                  ),
                );
              const wrongOwner = yield* attempt({
                commandId: "command_git",
                kind: "git-inspection",
              });
              yield* Effect.forEach(
                [
                  { arguments_: ["-v", "-i"] },
                  { environment: { ["LANG"]: "C" } },
                  { standardInput: "ignore" as const },
                  { workingDirectory: "/private/tmp" },
                ],
                (override) => attempt(secretStoreOwner, override),
              );
              yield* attempt({ ...secretStoreOwner, commandId: "command_x" });
              const reachedHelperBefore = yield* Effect.promise(() =>
                exists(fixture.helperMarker),
              );
              yield* attempt(secretStoreOwner);
              return { reachedHelperBefore, wrongOwner };
            }),
          ),
        ).pipe(Effect.provide(layer)),
      );

      expect(observed.wrongOwner).toMatchObject({
        _tag: "Failure",
        failure: {
          message:
            "The requested executable is not admitted by the vouch policy.",
        },
      });
      expect(observed.reachedHelperBefore).toBe(false);
      expect(await exists(fixture.helperMarker)).toBe(true);
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });

  it.each([
    [
      "stale helper digest",
      (fixture: Awaited<ReturnType<typeof makeFixture>>) => ({
        identity: { ...fixture.identity, sha256: "0".repeat(64) },
        nodeExecutablePath: fixture.nodeExecutablePath,
      }),
    ],
    [
      "relative node path",
      (fixture: Awaited<ReturnType<typeof makeFixture>>) => ({
        identity: fixture.identity,
        nodeExecutablePath: "maia-node.mjs",
      }),
    ],
  ] as const)("fails the layer for a %s", async (_name, sourceInput) => {
    const fixture = await makeFixture();
    try {
      const layer = makePosixSourceCandidateLayer(sourceInput(fixture));
      const result = await Effect.runPromise(
        Effect.result(
          Effect.scoped(
            ProcessResourceManager.use((manager) => manager.health),
          ).pipe(Effect.provide(layer)),
        ),
      );

      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "path_invalid",
          message: "The Maia native process-host artifact is not qualified.",
        },
      });
      expect(await exists(fixture.helperMarker)).toBe(false);
    } finally {
      await rm(fixture.root, { force: true, recursive: true });
    }
  });
});
