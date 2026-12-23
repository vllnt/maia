import { createHash, randomUUID } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createConnection } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import {
  localNodeStatusResultSchema,
  nodeApiConnectionDescriptorSchema,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import { ConfigProvider, Deferred, Effect, Fiber } from "effect";
import { afterEach, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 15_000 });

import { executorHostRefusal } from "../harness/sandbox-host/index.js";
import { maiaSkillOf } from "../maia-skills/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { unavailableProcessResourceManagerHealth } from "../runtime/process/resource/index.js";
import { PROCESS_HOST_PROTOCOL_VERSION } from "../runtime/process/resource/native-host/protocol/index.js";
import type { HostAuthoritySetting } from "../session/host-authority/index.js";
import type { DatabaseHealth } from "../storage/database/index.js";

import { runDesktopNode } from "./run-desktop-node.js";
import {
  checkoutOf,
  createStatus,
  hostCheckDenials,
  hostNameOf,
  nodeExecutorHost,
  readDevelopmentCheckout,
  statusReadDenials,
} from "./status/index.js";
import { waitForStartupPath } from "./testing/startup-path.js";

const roots = new Set<string>();
const noOperation = (): void => {
  return;
};

afterEach(async () => {
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const withDeadline = async <T>(
  promise: Promise<T>,
  label: string,
): Promise<T> => {
  let timeout: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(`${label} timed out.`));
    }, 8000);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
};

const waitForReadiness = (
  readyWritten: Deferred.Deferred<true>,
  fiber: Fiber.Fiber<void, NodeRuntimeError>,
) =>
  Deferred.await(readyWritten).pipe(
    Effect.raceFirst(
      Fiber.join(fiber).pipe(
        Effect.andThen(
          Effect.fail(
            new Error("The Node exited before publishing readiness."),
          ),
        ),
      ),
    ),
    Effect.timeout("8 seconds"),
    Effect.runPromise,
  );

const expectMissing = async (path: string): Promise<void> => {
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
};

const expectNoListener = (address: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(address);
    const finish = (error?: Error): void => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      socket.destroy();
      if (error === undefined) {
        resolve();
        return;
      }
      reject(error);
    };
    const onConnect = (): void => {
      finish(new Error(`Unexpected listener at ${address}.`));
    };
    const onError = (error: NodeJS.ErrnoException): void => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        finish();
        return;
      }
      finish(error);
    };
    socket.once("connect", onConnect);
    socket.once("error", onError);
  });

const restoreEnvironment = (
  name: string,
  previous: string | undefined,
): void => {
  if (previous === undefined) {
    Reflect.deleteProperty(process.env, name);
    return;
  }
  process.env[name] = previous;
};

const skipWindows = it.skipIf(process.platform === "win32");

skipWindows(
  "publishes one discoverable Node API and releases it after shutdown",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-na-"));
    roots.add(root);
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    const previousMode = process.env.MAIA_TEST_MODE;
    const previousFixture =
      process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE;
    process.env.MAIA_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
    const readyWritten = Deferred.makeUnsafe<true>();
    let stdout = "";
    const fiber = Effect.runFork(
      runDesktopNode({
        io: {
          stderr: noOperation,
          stdout: (text) => {
            stdout += text;
            Deferred.doneUnsafe(readyWritten, Effect.succeed(true));
          },
        },
        profile: "default",
        runtimeRootOverride: root,
        version: "0.0.0-test",
      }),
    );
    try {
      await waitForReadiness(readyWritten, fiber);
      const line = stdout
        .trim()
        .split("\n")
        .find((candidate) => candidate.includes('"maia.node-api.ready"'));
      expect(line).toBeDefined();
      const ready = nodeApiReadyRecordSchema.parse(JSON.parse(line ?? ""));
      const descriptor = nodeApiConnectionDescriptorSchema.parse(
        JSON.parse(await readFile(location.connectionDescriptorPath, "utf8")),
      );
      expect(descriptor.endpoint).toEqual(ready.endpoint);
      expect(descriptor.instanceId).toBe(ready.instanceId);
      const connection = await connectNodeApi({ runtimeRootOverride: root });
      expect(connection.status).toMatchObject({
        instanceId: ready.instanceId,
        lifecycle: "ready",
        method: "node.status",
      });
      await expectMissing(location.endpointAddress);
      await expectMissing(location.controlEndpointAddress);
      await expectNoListener(location.endpointAddress);
      await expectNoListener(location.controlEndpointAddress);
      await expect(
        connection.client.shutdown({ messageId: "node_api_runtime_shutdown" }),
      ).resolves.toMatchObject({ accepted: true, method: "node.shutdown" });
      await withDeadline(Effect.runPromise(Fiber.join(fiber)), "Node shutdown");
      await expectMissing(location.connectionDescriptorPath);
      await expect(
        fetch(`${ready.endpoint.origin}${ready.endpoint.operationPath}`),
      ).rejects.toBeDefined();
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));
      restoreEnvironment("MAIA_TEST_MODE", previousMode);
      restoreEnvironment(
        "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
        previousFixture,
      );
    }
  },
);

/** Variables that would point a harness folder away from the test's home. */
const HARNESS_ROOTS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const;

skipWindows(
  "shows the Maia skills in the user folders of the home the Node runs with",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-ms-"));
    const home = await mkdtemp("/tmp/m-ms-home-");
    roots.add(root);
    roots.add(home);
    const skill = maiaSkillOf("maia-orchestration");
    const folder = join(home, ".claude/skills", skill.name);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "SKILL.md"), skill.markdown);
    const harnessRoots = HARNESS_ROOTS.map(
      (name) => [name, process.env[name]] as const,
    );
    const previous = {
      fixture: process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE,
      home: process.env.HOME,
      mode: process.env.MAIA_TEST_MODE,
    };
    process.env.MAIA_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
    process.env.HOME = home;
    // Each harness folder comes from the throwaway home alone, never this machine's own.
    HARNESS_ROOTS.forEach((name) => {
      Reflect.deleteProperty(process.env, name);
    });
    const readyWritten = Deferred.makeUnsafe<true>();
    const fiber = Effect.runFork(
      runDesktopNode({
        io: {
          stderr: noOperation,
          stdout: () => {
            Deferred.doneUnsafe(readyWritten, Effect.succeed(true));
          },
        },
        profile: "default",
        runtimeRootOverride: root,
        version: "0.0.0-test",
      }),
    );
    try {
      await waitForReadiness(readyWritten, fiber);
      const connection = await connectNodeApi({ runtimeRootOverride: root });
      const shown = await connection.client.showSkillsSync(
        { workspace: "team" },
        { messageId: "maia_skills_show" },
      );
      expect(shown.maiaSkills).toEqual([
        {
          digest: `sha256:${skill.digest}`,
          harnesses: [
            {
              digest: `sha256:${skill.digest}`,
              id: "claude-code",
              state: "installed",
              version: skill.version,
            },
            { id: "codex-cli", state: "missing" },
          ],
          name: skill.name,
          version: skill.version,
        },
      ]);
      await connection.client.shutdown({ messageId: "maia_skills_shutdown" });
      await withDeadline(Effect.runPromise(Fiber.join(fiber)), "Node shutdown");
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));
      restoreEnvironment("HOME", previous.home);
      harnessRoots.forEach(([name, value]) => {
        restoreEnvironment(name, value);
      });
      restoreEnvironment("MAIA_TEST_MODE", previous.mode);
      restoreEnvironment(
        "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
        previous.fixture,
      );
    }
  },
);

skipWindows(
  "serves the supported protocol window whatever protocol versions the options of the run name",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-pw-"));
    roots.add(root);
    const previousMode = process.env.MAIA_TEST_MODE;
    const previousFixture =
      process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE;
    process.env.MAIA_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
    const readyWritten = Deferred.makeUnsafe<true>();
    // The window is a seam of the server alone. A run whose options could set it would refuse its own clients here, as this window holds no version they speak.
    const options = {
      io: {
        stderr: noOperation,
        stdout: () => {
          Deferred.doneUnsafe(readyWritten, Effect.succeed(true));
        },
      },
      profile: "default",
      runtimeRootOverride: root,
      supportedProtocolVersions: ["maia.protocol/v0forged"],
      version: "0.0.0-test",
    };
    const fiber = Effect.runFork(runDesktopNode(options));
    try {
      await waitForReadiness(readyWritten, fiber);
      const connection = await connectNodeApi({ runtimeRootOverride: root });
      expect(connection.status).toMatchObject({
        lifecycle: "ready",
        method: "node.status",
      });
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));
      restoreEnvironment("MAIA_TEST_MODE", previousMode);
      restoreEnvironment(
        "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
        previousFixture,
      );
    }
  },
);

skipWindows(
  "does not listen, publish readiness, or accept a request before reconciliation",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-ra-"));
    roots.add(root);
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    const previousMode = process.env.MAIA_TEST_MODE;
    const previousFixture =
      process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE;
    const previousBarrier = process.env.MAIA_NODE_TEST_RECONCILE_BARRIER;
    process.env.MAIA_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
    process.env.MAIA_NODE_TEST_RECONCILE_BARRIER = "1";
    let stdout = "";
    const program = runDesktopNode({
      io: {
        stderr: noOperation,
        stdout: (text) => {
          stdout += text;
        },
      },
      profile: "default",
      runtimeRootOverride: root,
      version: "0.0.0-test",
    });
    const fiber = Effect.runFork(program);

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* waitForStartupPath(
            location.runtimeDirectory,
            "runtime directory creation",
            fiber,
          );
          yield* waitForStartupPath(
            join(location.runtimeDirectory, "reconciliation-admission.barrier"),
            "reconciliation admission barrier creation",
            fiber,
          );
        }).pipe(Effect.provide(NodeFileSystem.layer)),
      );
      await expect(access(location.credentialPath)).resolves.toBeUndefined();
      await expect(access(location.lockPath)).resolves.toBeUndefined();
      await expectMissing(location.endpointAddress);
      await expectMissing(location.controlEndpointAddress);
      await expectMissing(location.connectionDescriptorPath);
      await expectNoListener(location.endpointAddress);
      await expectNoListener(location.controlEndpointAddress);
      expect(stdout).toBe("");
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));
      restoreEnvironment("MAIA_TEST_MODE", previousMode);
      restoreEnvironment(
        "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
        previousFixture,
      );
      restoreEnvironment("MAIA_NODE_TEST_RECONCILE_BARRIER", previousBarrier);
    }
  },
);

const darwinArm64 =
  process.platform === "darwin" && process.arch === "arm64" ? it : it.skip;

darwinArm64(
  "composes the verified H2 and E2 source layer in an ordinary node without launching a consumer",
  async () => {
    const fixtureRoot = await mkdtemp(join(tmpdir(), "maia-h2-node-"));
    const home = join(fixtureRoot, "home");
    const helperMarker = join(fixtureRoot, "helper-started.txt");
    const helperSource = `#!/bin/sh\ntouch ${JSON.stringify(helperMarker)}\nexit 99\n`;
    const helperPath = join(fixtureRoot, "maia-process-host-darwin-arm64");
    const nodeExecutablePath = join(fixtureRoot, "maia-node.mjs");
    const profile = `h2-${randomUUID()}`;
    const location = resolveCurrentLocalNodeProfileLocation({ profile });
    roots.add(fixtureRoot);
    roots.add(location.runtimeDirectory);
    await Promise.all([
      mkdir(location.runtimeRoot, { mode: 0o700, recursive: true }),
      writeFile(helperPath, helperSource, { mode: 0o700 }),
      writeFile(nodeExecutablePath, "// fixture\n", { mode: 0o600 }),
    ]);
    await chmod(helperPath, 0o700);
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    const readyWritten = Deferred.makeUnsafe<true>();
    let stdout = "";
    const fiber = Effect.runFork(
      runDesktopNode({
        io: {
          stderr: noOperation,
          stdout: (text) => {
            stdout += text;
            Deferred.doneUnsafe(readyWritten, Effect.succeed(true));
          },
        },
        nativeProcessHostIdentity: {
          basename: "maia-process-host-darwin-arm64",
          protocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
          sha256: createHash("sha256").update(helperSource).digest("hex"),
          targetTriple: "darwin-arm64",
        },
        nodeExecutablePath,
        profile,
        version: "0.0.0-test",
      }),
    );

    try {
      await waitForReadiness(readyWritten, fiber);
      expect(stdout).toContain('"kind":"maia.node-api.ready"');
      await expectMissing(helperMarker);
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));
      restoreEnvironment("HOME", previousHome);
    }
  },
);

skipWindows(
  "fails closed without listen or readiness when reconciliation fails",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-rf-"));
    roots.add(root);
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    const previousMode = process.env.MAIA_TEST_MODE;
    const previousFixture =
      process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE;
    const previousFailure = process.env.MAIA_NODE_TEST_RECONCILE_FAILURE;
    process.env.MAIA_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
    process.env.MAIA_NODE_TEST_RECONCILE_FAILURE = "1";
    let stdout = "";
    const program = runDesktopNode({
      io: {
        stderr: noOperation,
        stdout: (text) => {
          stdout += text;
        },
      },
      profile: "default",
      runtimeRootOverride: root,
      version: "0.0.0-test",
    });

    try {
      const failure = await Effect.runPromise(program.pipe(Effect.flip));
      expect(failure).toMatchObject({
        code: "internal_error",
        message: "Session activation reconciliation failed.",
        retryable: false,
      });
      expect(stdout).toBe("");
      await expectMissing(location.endpointAddress);
      await expectMissing(location.controlEndpointAddress);
      await expectMissing(location.connectionDescriptorPath);
      await expectMissing(location.lockPath);
      await expectMissing(location.credentialPath);
      await expectNoListener(location.endpointAddress);
      await expectNoListener(location.controlEndpointAddress);
    } finally {
      restoreEnvironment("MAIA_TEST_MODE", previousMode);
      restoreEnvironment(
        "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
        previousFixture,
      );
      restoreEnvironment("MAIA_NODE_TEST_RECONCILE_FAILURE", previousFailure);
    }
  },
);

skipWindows(
  "runs the after-lock check while the profile lock is held and stops the start when it fails",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-al-"));
    roots.add(root);
    const location = resolveCurrentLocalNodeProfileLocation({
      profile: "default",
      runtimeRootOverride: root,
    });
    const previousMode = process.env.MAIA_TEST_MODE;
    const previousFixture =
      process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE;
    process.env.MAIA_TEST_MODE = "1";
    process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
    let stdout = "";
    let lockHeldDuringCheck = false;
    let checkedProfile = "";
    const program = runDesktopNode({
      afterProfileLock: (profile) =>
        Effect.promise(() =>
          access(location.lockPath).then(() => {
            lockHeldDuringCheck = true;
            checkedProfile = profile;
          }),
        ).pipe(
          Effect.andThen(
            Effect.fail(
              makeNodeRuntimeError(
                "release_refused",
                "Another version is selected.",
                true,
              ),
            ),
          ),
        ),
      io: {
        stderr: noOperation,
        stdout: (text) => {
          stdout += text;
        },
      },
      profile: "default",
      runtimeRootOverride: root,
      version: "0.0.0-test",
    });

    try {
      const failure = await Effect.runPromise(program.pipe(Effect.flip));
      expect(failure).toMatchObject({
        code: "release_refused",
        retryable: true,
      });
      expect(lockHeldDuringCheck).toBe(true);
      expect(checkedProfile).toBe("default");
      expect(stdout).toBe("");
      await expectMissing(location.endpointAddress);
      await expectMissing(location.connectionDescriptorPath);
      await expectMissing(location.lockPath);
      await expectNoListener(location.endpointAddress);
    } finally {
      restoreEnvironment("MAIA_TEST_MODE", previousMode);
      restoreEnvironment(
        "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
        previousFixture,
      );
    }
  },
);

it("reads storage health on every status run", async () => {
  let integrity: DatabaseHealth["integrity"] = "ok";
  const status = createStatus(
    {
      context: {
        actor: { getSnapshot: () => ({ value: "ready" }) },
        instanceId: "instance_status_test",
      },
      paths: { profile: "default" },
      startedAt: "2026-10-31T00:00:00.000Z",
    },
    () => ({
      integrity,
      journalMode: "wal",
      schemaTag: "test",
      schemaVersion: 1,
    }),
    { health: Effect.succeed(unavailableProcessResourceManagerHealth) },
  );

  const before = await Effect.runPromise(status());
  integrity = "unavailable";
  const after = await Effect.runPromise(status());

  expect(before.admissionCaps).toEqual({
    defaultAccountSessions: 2,
    maximumActiveSessions: 8,
  });
  expect(before.storage.integrity).toBe("ok");
  expect(after.storage.integrity).toBe("unavailable");
});

it("reports the release version and the build's source commit, and neither when the build has none", async () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const build = (options?: {
    readonly commit?: string;
    readonly version?: string;
  }) =>
    createStatus(
      {
        context: {
          actor: { getSnapshot: () => ({ value: "ready" }) },
          instanceId: "instance_status_test",
        },
        ...(options === undefined ? {} : { options }),
        paths: { profile: "default" },
        startedAt: "2026-10-31T00:00:00.000Z",
      },
      () => ({
        integrity: "ok",
        journalMode: "wal",
        schemaTag: "maia.node-storage/v1",
        schemaVersion: 1,
      }),
      { health: Effect.succeed(unavailableProcessResourceManagerHealth) },
    );

  const built = await Effect.runPromise(
    build({ commit, version: "0.1.0-canary.1" })(),
  );
  const unbuilt = await Effect.runPromise(build()());

  expect([built.version, built.commit]).toEqual(["0.1.0-canary.1", commit]);
  expect(localNodeStatusResultSchema.parse(built).commit).toBe(commit);
  expect("commit" in unbuilt || "version" in unbuilt).toBe(false);
});

const readCheckout = (environment: Record<string, string>) =>
  Effect.runPromise(
    readDevelopmentCheckout.pipe(
      Effect.provide(
        ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment)),
      ),
    ),
  );

it("reports the checkout a dev launcher names, and none for a short commit", async () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const status = (checkout?: ReturnType<typeof checkoutOf>) =>
    Effect.runPromise(
      createStatus(
        {
          context: {
            actor: { getSnapshot: () => ({ value: "ready" }) },
            instanceId: "instance_status_test",
          },
          ...(checkout === undefined ? {} : { options: { checkout } }),
          paths: { profile: "dev-fix-login-0a1b2c" },
          startedAt: "2026-10-31T00:00:00.000Z",
        },
        () => ({
          integrity: "ok",
          journalMode: "wal",
          schemaTag: "maia.node-storage/v1",
          schemaVersion: 1,
        }),
        { health: Effect.succeed(unavailableProcessResourceManagerHealth) },
      )(),
    );

  expect(
    await readCheckout({
      ["MAIA_DEV_CHECKOUT_BRANCH"]: "wt/fix-login",
      ["MAIA_DEV_CHECKOUT_COMMIT"]: commit,
    }),
  ).toEqual({ branch: "wt/fix-login", commit });
  expect(await readCheckout({ ["MAIA_DEV_CHECKOUT_COMMIT"]: commit })).toEqual({
    commit,
  });
  expect(
    await readCheckout({ ["MAIA_DEV_CHECKOUT_COMMIT"]: "0123456" }),
  ).toBeUndefined();
  expect(await readCheckout({})).toBeUndefined();
  expect(checkoutOf(commit, "a b")).toEqual({ commit });
  const reported = await status(checkoutOf(commit, "wt/fix-login"));
  expect(localNodeStatusResultSchema.parse(reported).checkout).toEqual({
    branch: "wt/fix-login",
    commit,
  });
  expect("checkout" in (await status())).toBe(false);
  // The status names the host the way the operating system does.
  expect(reported.hostName).toBe(hostNameOf(hostname()));
});

it("names the host as its operating system does, trimmed, and none for an empty or overlong name", () => {
  expect(hostNameOf("  build-box\n")).toBe("build-box");
  expect(hostNameOf("")).toBeUndefined();
  expect(hostNameOf(" \t ")).toBeUndefined();
  expect(hostNameOf("a".repeat(254))).toBeUndefined();
});

it("reads the worker read denials only when it knows the runtime folder and the workers' environment", () => {
  const base = {
    context: {
      actor: { getSnapshot: () => ({ value: "ready" }) },
      instanceId: "i",
    },
    startedAt: "2026-12-08T00:00:00.000Z",
  };
  const environment = { ["MAIA_HOME"]: "/home/user/.maia-test" };
  expect(
    statusReadDenials({
      ...base,
      executorEnvironment: environment,
      paths: { profile: "default", runtimeDirectory: "/tmp/maia-1000/abc" },
    }),
  ).toEqual(["/tmp/maia-1000/abc", "/home/user/.maia-test/auth.json"]);
  expect(
    statusReadDenials({
      ...base,
      paths: { profile: "default", runtimeDirectory: "/tmp/maia-1000/abc" },
    }),
  ).toEqual([]);
  expect(
    statusReadDenials({
      ...base,
      executorEnvironment: environment,
      paths: { profile: "default" },
    }),
  ).toEqual([]);
});

it("locates the state folder with the worker read denials, at admission and in status", () => {
  const environment = { ["MAIA_HOME"]: "/run/maia-test/home" };
  const paths = {
    runtimeDirectory: "/run/maia-test/run/abc",
    stateDirectory: "/tmp/maia-test-state/abc",
  };
  expect(hostCheckDenials(paths, environment)).toEqual([
    "/run/maia-test/run/abc",
    "/run/maia-test/home/auth.json",
    "/tmp/maia-test-state/abc",
  ]);
  expect(
    statusReadDenials({
      context: {
        actor: { getSnapshot: () => ({ value: "ready" }) },
        instanceId: "i",
      },
      executorEnvironment: environment,
      paths: { profile: "default", ...paths },
      startedAt: "2026-12-09T00:00:00.000Z",
    }),
  ).toEqual(hostCheckDenials(paths, environment));
});

it.runIf(process.platform === "linux")(
  "refuses Codex on a Linux host whose state folder alone lies inside /tmp",
  async () => {
    const environment = { ["MAIA_HOME"]: "/run/maia-test/home" };
    const reading = (stateDirectory: string) =>
      Effect.runPromise(
        nodeExecutorHost(
          hostCheckDenials(
            { runtimeDirectory: "/run/maia-test/run/abc", stateDirectory },
            environment,
          ),
        ),
      );
    const inside = await reading("/tmp/maia-test-state/abc");
    expect(inside?.readDenials).toBe("inside_tmp");
    expect(executorHostRefusal(inside, "codex-cli", "read")?.message).toContain(
      "XDG_STATE_HOME",
    );
    const outside = await reading("/run/maia-test/state/abc");
    expect(outside?.readDenials).toBe("outside_tmp");
  },
);

it("reports the event retention block only when the database gives one", async () => {
  const events = { checkpointBlocked: true, excessBytes: 9, oldestAgeMs: 5 };
  const seen: number[] = [];
  const build = (given?: DatabaseHealth["events"]) =>
    createStatus(
      {
        context: {
          actor: { getSnapshot: () => ({ value: "ready" }) },
          instanceId: "instance_status_test",
        },
        paths: { profile: "default" },
        startedAt: "2026-10-31T00:00:00.000Z",
      },
      (nowMs) => {
        seen.push(nowMs);
        return {
          ...(given === undefined ? {} : { events: given }),
          integrity: "ok",
          journalMode: "wal",
          schemaTag: "test",
          schemaVersion: 1,
        };
      },
      { health: Effect.succeed(unavailableProcessResourceManagerHealth) },
    );

  const present = await Effect.runPromise(build(events)());
  const absent = await Effect.runPromise(build()());

  expect(present.storage.events).toEqual(events);
  expect("events" in absent.storage).toBe(false);
  expect(seen).toHaveLength(2);
});

effectIt.effect("reports the configured admission caps", () =>
  Effect.gen(function* () {
    const admissionCaps = {
      defaultAccountSessions: 12,
      maximumActiveSessions: 32,
    };
    const status = createStatus(
      {
        admissionCaps,
        context: {
          actor: { getSnapshot: () => ({ value: "ready" }) },
          instanceId: "instance_caps",
        },
        paths: { profile: "default" },
        startedAt: "2026-11-02T00:00:00.000Z",
      },
      () => ({
        integrity: "ok",
        journalMode: "wal",
        schemaTag: "test",
        schemaVersion: 1,
      }),
      { health: Effect.succeed(unavailableProcessResourceManagerHealth) },
    );
    expect((yield* status()).admissionCaps).toEqual(admissionCaps);
  }),
);

it("reports the host-authority switch, off when none is given", async () => {
  const build = (hostAuthority?: HostAuthoritySetting) =>
    createStatus(
      {
        context: {
          actor: { getSnapshot: () => ({ value: "ready" }) },
          instanceId: "instance_status_test",
        },
        ...(hostAuthority === undefined ? {} : { options: { hostAuthority } }),
        paths: { profile: "default" },
        startedAt: "2026-10-31T00:00:00.000Z",
      },
      () => ({
        integrity: "ok",
        journalMode: "wal",
        schemaTag: "test",
        schemaVersion: 1,
      }),
      { health: Effect.succeed(unavailableProcessResourceManagerHealth) },
    );

  const reported = await Promise.all(
    (["disabled", "enabled", undefined] as const).map((value) =>
      Effect.runPromise(build(value)()).then((status) => status.hostAuthority),
    ),
  );

  expect(reported).toEqual(["disabled", "enabled", "disabled"]);
});

/** A status as a Node builds it, with or without the state directory and release version it knows. */
const statusOf = (known: boolean) =>
  createStatus(
    {
      context: {
        actor: { getSnapshot: () => ({ value: "ready" }) },
        instanceId: "instance_status_test",
      },
      ...(known ? { options: { version: "0.9.0" } } : {}),
      paths: {
        profile: "default",
        ...(known ? { stateDirectory: tmpdir() } : {}),
      },
      startedAt: "2026-11-18T00:00:00.000Z",
    },
    () => ({
      integrity: "ok",
      journalMode: "wal",
      schemaTag: "maia.node-storage/v3",
      schemaVersion: 3,
    }),
    { health: Effect.succeed(unavailableProcessResourceManagerHealth) },
  )();

effectIt.effect(
  "reads the host's load, memory and disk with their time, and the release version, when the Node knows its state directory",
  () =>
    Effect.gen(function* () {
      const known = yield* statusOf(true);
      const unknown = yield* statusOf(false);

      expect(localNodeStatusResultSchema.safeParse(known).success).toBe(true);
      expect(known.version).toBe("0.9.0");
      expect(known.host?.observedAt).toBe("1970-01-01T00:00:00.000Z");
      expect(Object.keys(known.host ?? {}).toSorted()).toEqual([
        "diskFreePercent",
        "loadPerCpu",
        "memoryAvailablePercent",
        "observedAt",
      ]);
      expect("host" in unknown || "version" in unknown).toBe(false);
    }),
);
