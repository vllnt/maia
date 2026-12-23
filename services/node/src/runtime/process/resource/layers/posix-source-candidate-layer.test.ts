import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import {
  access,
  chmod,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ProcessResourceLaunchRequest } from "../contract/index.js";
import { ProcessResourceManager } from "../manager/index.js";
import { PROCESS_HOST_PROTOCOL_VERSION } from "../native-host/protocol/index.js";

import {
  inspectSystemTargets,
  makePosixSourceCandidateLayer,
} from "./posix-source-candidate-layer.js";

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

/** A regular file root owns, standing in for `/usr/bin/bwrap`; a host without one skips that case. */
const rootOwnedFile = ["/usr/bin/true", "/bin/true"].find((path) => {
  try {
    const metadata = lstatSync(path);
    return metadata.isFile() && metadata.uid === 0;
  } catch {
    return false;
  }
});

const TOOL_BODY = (name: string): string => `#!/bin/sh\n# ${name}\n`;

/** A tool file the vouch policy accepts at 0700 and refuses once others can write it. */
const writeTool = async (root: string, name: string, mode = 0o700) => {
  const path = join(root, name);
  await writeFile(path, TOOL_BODY(name), { mode });
  await chmod(path, mode);
  return { adapterVersion: `${name}-test-v1`, path };
};

const withToolRoot = async (
  body: (root: string) => Promise<void>,
): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), "maia-system-tools-"));
  try {
    await body(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

describe("system tools of the POSIX source candidate", () => {
  it("vouches the credentials tool beside Git for the secret-store owner", async () => {
    await withToolRoot(async (root) => {
      const git = await writeTool(root, "git");
      const creds = await writeTool(root, "systemd-creds");

      const targets = await Effect.runPromise(
        inspectSystemTargets({ creds, git }),
      );

      expect(targets.map(({ adapter }) => adapter)).toEqual([
        "git",
        "systemd-creds",
      ]);
      expect(targets[1]).toMatchObject({
        adapterVersion: "systemd-creds-test-v1",
        executablePath: creds.path,
        ownerKinds: ["secret-store"],
        sandboxPolicyRevision: "systemd-creds-user-v1",
        sha256: createHash("sha256")
          .update(TOOL_BODY("systemd-creds"))
          .digest("hex"),
      });
    });
  });

  it("starts without a credentials tool that is absent or that the policy refuses", async () => {
    await withToolRoot(async (root) => {
      const git = await writeTool(root, "git");
      const absent = { adapterVersion: "absent-v1", path: join(root, "gone") };
      const writable = await writeTool(root, "writable-creds", 0o702);

      const withAbsent = await Effect.runPromise(
        inspectSystemTargets({ creds: absent, git }),
      );
      const withWritable = await Effect.runPromise(
        inspectSystemTargets({ creds: writable, git }),
      );
      const without = await Effect.runPromise(inspectSystemTargets({ git }));

      expect(withAbsent.map(({ adapter }) => adapter)).toEqual(["git"]);
      expect(withWritable.map(({ adapter }) => adapter)).toEqual(["git"]);
      expect(without.map(({ adapter }) => adapter)).toEqual(["git"]);
    });
  });

  it.skipIf(rootOwnedFile === undefined)(
    "vouches a root-owned bubblewrap for Project commands alone",
    async () => {
      await withToolRoot(async (root) => {
        const git = await writeTool(root, "git");
        const bwrap = {
          adapterVersion: "bubblewrap-test-v1",
          path: rootOwnedFile ?? "",
        };

        const targets = await Effect.runPromise(
          inspectSystemTargets({ bwrap, git }),
        );

        expect(
          targets.map(({ adapter, ownerKinds }) => [adapter, ownerKinds]),
        ).toEqual([
          ["git", ["git-inspection"]],
          ["bubblewrap", ["execution-command"]],
        ]);
        expect(targets[1]).toMatchObject({
          executablePath: rootOwnedFile,
          sandboxPolicyRevision: "bubblewrap-contained-script-v1",
        });
      });
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "starts without a bubblewrap that is absent, a link, or not root's",
    async () => {
      await withToolRoot(async (root) => {
        const git = await writeTool(root, "git");
        const own = await writeTool(root, "bwrap");
        const link = join(root, "linked-bwrap");
        await symlink(rootOwnedFile ?? "/usr/bin/true", link);
        const variants = [
          { adapterVersion: "absent-v1", path: join(root, "gone") },
          { adapterVersion: "link-v1", path: link },
          own,
        ];

        const adapters = await Promise.all(
          variants.map((bwrap) =>
            Effect.runPromise(
              inspectSystemTargets({ bwrap, git }).pipe(
                Effect.map((targets) => targets.map(({ adapter }) => adapter)),
              ),
            ),
          ),
        );

        expect(adapters).toEqual([["git"], ["git"], ["git"]]);
      });
    },
  );

  it("vouches each listed login shell the host has for a person's Terminal", async () => {
    await withToolRoot(async (root) => {
      const git = await writeTool(root, "git");
      const bash = await writeTool(root, "bash");
      const writable = await writeTool(root, "zsh", 0o702);

      const targets = await Effect.runPromise(
        inspectSystemTargets({
          git,
          shells: [bash.path, join(root, "gone"), writable.path],
        }),
      );

      expect(targets.map(({ adapter }) => adapter)).toEqual([
        "git",
        "terminal",
      ]);
      expect(targets[1]).toMatchObject({
        adapterVersion: "login-shell-v1",
        executablePath: bash.path,
        ownerKinds: ["interactive-terminal"],
        sandboxPolicyRevision: "local-user-interactive-terminal-v1",
        sha256: createHash("sha256").update(TOOL_BODY("bash")).digest("hex"),
      });
    });
  });

  it("still requires Git and the Keychain tool to pass the policy", async () => {
    await withToolRoot(async (root) => {
      const git = await writeTool(root, "git");
      const security = await writeTool(root, "security", 0o702);
      const absent = { adapterVersion: "absent-v1", path: join(root, "gone") };

      const refusedSecurity = await Effect.runPromise(
        Effect.result(inspectSystemTargets({ git, security })),
      );
      const absentGit = await Effect.runPromise(
        Effect.result(inspectSystemTargets({ git: absent })),
      );

      expect(refusedSecurity._tag).toBe("Failure");
      expect(absentGit._tag).toBe("Failure");
    });
  });
});
