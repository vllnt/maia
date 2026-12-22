import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  type Scope,
} from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../../runtime/process/resource/contract/index.js";
import {
  makePosixSourceCandidateLayer,
  ProcessResourceManager,
} from "../../runtime/process/resource/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import { makeTelemetryLayer } from "../../telemetry/index.js";
import {
  execFilePromise,
  fixture,
  supportsDarwinHost,
  waitForActiveCount,
} from "../../testing/darwin-native-host.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import { makePs, ownedEntries } from "../../testing/process-inspection.js";
import { describeSecretStoreContract } from "../../testing/secret-store-contract.js";
import { secretAccount } from "../credentials/index.js";
import { gatewayKeyRef, type SecretRef } from "../credentials/index.js";

import {
  KEYCHAIN_SERVICE,
  KeychainFailure,
  type KeychainRun,
  makeKeychainSecretStore,
} from "./keychain.js";
import { keychainStoreFor, makeKeychainRunner } from "./runner.js";
import { selectSecretStore } from "./select.js";

const SECURITY = "/usr/bin/security";
const PASSWORD = "throwaway-keychain-password";
const STORE = "store_integration_0123";
const A = gatewayKeyRef("connection_a");
const B = gatewayKeyRef("connection_b");
const SECRET = "sk-integration-secret-0123456789";
const CANARY = "sk-canary-7f3a9c51d2e84b60a1c9";
const NEXT_CANARY = "sk-canary-0b8e47d6a3f1925c7e40";
const OTHER = "sk-integration-other-9876543210";

type TemporaryKeychain = { readonly path: string; readonly root: string };

/** The paths in the user's keychain search list. */
const userSearchList = async (): Promise<readonly string[]> => {
  const { stdout } = await execFilePromise(SECURITY, [
    "list-keychains",
    "-d",
    "user",
  ]);
  return stdout
    .split("\n")
    .map((line) => line.trim().replace(/^"(.*)"$/u, "$1"))
    .filter((line) => line !== "");
};

/**
 * Creates a keychain file and restores the user's search list unchanged.
 * `create-keychain` adds the new keychain to that list; the store names its
 * keychain by path, so the list never needs a test keychain.
 */
const createKeychainFile = async (path: string): Promise<void> => {
  const searchList = await userSearchList();
  await execFilePromise(SECURITY, ["create-keychain", "-p", PASSWORD, path]);
  await execFilePromise(SECURITY, [
    "list-keychains",
    "-d",
    "user",
    "-s",
    ...searchList,
  ]);
};

const createKeychain = async (): Promise<TemporaryKeychain> => {
  const root = await mkdtemp(join(fixture.root, "keychain dir "));
  const path = join(root, "maia test.keychain-db");
  await createKeychainFile(path);
  await execFilePromise(SECURITY, ["set-keychain-settings", path]);
  await execFilePromise(SECURITY, ["unlock-keychain", "-p", PASSWORD, path]);
  return { path, root };
};

const removeKeychain = async (keychain: TemporaryKeychain): Promise<void> => {
  try {
    await execFilePromise(SECURITY, ["delete-keychain", keychain.path]);
  } catch {
    /* already deleted by the test */
  }
  await rm(keychain.root, { force: true, recursive: true });
};

const temporaryKeychain = Effect.acquireRelease(
  Effect.promise(createKeychain),
  (keychain) => Effect.promise(() => removeKeychain(keychain)),
);

const sourceLayer = () =>
  makePosixSourceCandidateLayer({
    identity: {
      basename: fixture.artifact.basename,
      protocolVersion: fixture.artifact.protocolVersion,
      sha256: fixture.artifact.sha256,
      targetTriple: fixture.artifact.targetTriple,
    },
    nodeExecutablePath: fixture.artifact.nodeExecutablePath,
  });

/** A real process manager for as long as the scope lives. */
const managerInScope = Effect.suspend(() => Layer.build(sourceLayer())).pipe(
  Effect.map((context) => Context.get(context, ProcessResourceManager)),
  Effect.orDie,
);

const storeOver = (
  manager: ProcessResourceManagerService,
  keychain: TemporaryKeychain,
  options: { readonly run?: KeychainRun; readonly storeId?: string } = {},
) =>
  Effect.gen(function* () {
    const run = options.run ?? (yield* makeKeychainRunner(manager));
    return yield* makeKeychainSecretStore({
      keychainPath: keychain.path,
      run,
      storeId: options.storeId ?? STORE,
    });
  });

const realStore = Effect.gen(function* () {
  const keychain = yield* temporaryKeychain;
  const manager = yield* managerInScope;
  return yield* storeOver(manager, keychain);
}).pipe(Effect.provide(NodeCrypto.layer), Effect.orDie);

const scoped = <TValue>(
  use: (
    manager: ProcessResourceManagerService,
    keychain: TemporaryKeychain,
  ) => Effect.Effect<TValue, unknown, Scope.Scope | SecureRandom.SecureRandom>,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const keychain = yield* temporaryKeychain;
        const manager = yield* managerInScope;
        return yield* use(manager, keychain);
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  );

const putAndGet = (
  store: Effect.Success<ReturnType<typeof storeOver>>,
  ref: SecretRef,
  value: string,
) =>
  Effect.gen(function* () {
    const custody = yield* store.put(ref, Redacted.make(value));
    return { custody, value: Redacted.value(yield* store.get(ref)) };
  });

/**
 * A manager whose helpers run `then` after the helper takes its command and
 * before its input closes, so a test acts while the tool holds the secret.
 */
const afterWrite = (
  manager: ProcessResourceManagerService,
  then: (process_: ManagedOrdinaryProcess) => Effect.Effect<void>,
): ProcessResourceManagerService => ({
  ...manager,
  spawn: (request) =>
    manager.spawn(request).pipe(
      Effect.map((process_) => {
        if (process_.control !== "process") return process_;
        const input = process_.standardInput;
        if (input === undefined) return process_;
        return {
          ...process_,
          standardInput: {
            ...input,
            write: (chunk: Uint8Array) =>
              input.write(chunk).pipe(Effect.andThen(then(process_))),
          },
        } satisfies ManagedOrdinaryProcess;
      }),
    ),
});

/**
 * At each launch, once the helper holds its command, records its own entry in
 * the process list with its environment, and the Node's health and snapshots
 * of it. The entry comes from the helper's pid, found through this test
 * process's descendants; a failed inspection stops the test without any
 * process-list text.
 */
const noteProcess = (
  manager: ProcessResourceManagerService,
  notes: {
    readonly helpers: (readonly string[])[];
    readonly metadata: string[];
  },
) =>
  afterWrite(manager, (process_) =>
    Effect.gen(function* () {
      notes.helpers.push(
        yield* ownedEntries({
          executable: SECURITY,
          ownerPid: process.pid,
          ps: makePs(),
        }),
      );
      notes.metadata.push(
        JSON.stringify({
          health: yield* manager.health,
          latest: yield* process_.latestSnapshot,
          recent: yield* process_.recentSnapshots,
          sampling: yield* process_.samplingDiagnostics,
        }),
      );
    }).pipe(Effect.orDie),
  );

/**
 * A GUI login session holds a call on a locked keychain at an unlock prompt
 * that an unattended runner cannot answer, so the call lasts until the
 * runner's deadline. A background session, such as ssh or an agent without a
 * display, fails the call at once as locked. Each session gets its own test.
 * The held-prompt test runs on the CI macOS job alone: it must never put an
 * unlock prompt on a person's screen on their own Mac.
 */
const guiSession =
  supportsDarwinHost &&
  execFileSync("/bin/launchctl", ["managername"], {
    encoding: "utf8",
  }).trim() === "Aqua";

/** The deadline holds a call for 10 s; the test adds its setup around it. */
const HELD_CALL_TEST_TIMEOUT_MILLISECONDS = 60_000;

/** 72 launches of the tool in four lanes need room beyond the default 5 s on a busy host. */
const LAUNCH_HEAVY_TEST_TIMEOUT_MILLISECONDS = 30_000;

const describeDarwin = supportsDarwinHost ? describe : describe.skip;

describe("Keychain tests on the macOS CI job", () => {
  it("run instead of being skipped", () => {
    if (process.env.GITHUB_ACTIONS === "true" && process.platform === "darwin")
      expect(supportsDarwinHost).toBe(true);
  });
});

describeDarwin("keychain secret store on the real Keychain", () => {
  describeSecretStoreContract("keychain (real security)", realStore);

  it("keeps a secret across a restart of the process manager", async () => {
    const keychain = await createKeychain();
    try {
      const first = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const manager = yield* managerInScope;
            const store = yield* storeOver(manager, keychain);
            return yield* putAndGet(store, A, SECRET);
          }),
        ).pipe(Effect.provide(NodeCrypto.layer)),
      );
      const second = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const manager = yield* managerInScope;
            const store = yield* storeOver(manager, keychain);
            const again = yield* store.put(A, Redacted.make(OTHER));
            return { again, value: Redacted.value(yield* store.get(A)) };
          }),
        ).pipe(Effect.provide(NodeCrypto.layer)),
      );

      expect(first).toEqual({ custody: "stored", value: SECRET });
      expect(second).toEqual({ again: "kept", value: SECRET });
    } finally {
      await removeKeychain(keychain);
    }
  });

  it("keeps two stores in one keychain apart", async () => {
    const values = await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const first = yield* storeOver(manager, keychain, {
          storeId: "root_1",
        });
        const second = yield* storeOver(manager, keychain, {
          storeId: "root_2",
        });
        yield* first.put(A, Redacted.make(SECRET));
        yield* second.put(A, Redacted.make(OTHER));
        return [
          Redacted.value(yield* first.get(A)),
          Redacted.value(yield* second.get(A)),
          yield* Effect.flip(first.get(B)).pipe(Effect.map((e) => e.code)),
        ];
      }),
    );

    expect(values).toEqual([SECRET, OTHER, "storage_failed"]);
  });

  it("lets exactly one of several racing writers store a name and keeps that value for all", async () => {
    const candidates = Array.from(
      { length: 4 },
      (_unused, index) => `sk-writer-${String(index)}-0123456789`,
    );
    const outcome = await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const store = yield* storeOver(manager, keychain);
        const custody = yield* Effect.forEach(
          candidates,
          (value) => store.put(A, Redacted.make(value)),
          { concurrency: "unbounded" },
        );
        return { custody, value: Redacted.value(yield* store.get(A)) };
      }),
    );

    expect([...outcome.custody].sort()).toEqual([
      "kept",
      "kept",
      "kept",
      "stored",
    ]);
    expect(outcome.value).toBe(candidates[outcome.custody.indexOf("stored")]);
  });

  it("refuses to read or to keep an item that a swap left under another name", async () => {
    const result = await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const store = yield* storeOver(manager, keychain);
        yield* store.put(A, Redacted.make(SECRET));
        yield* store.put(B, Redacted.make(OTHER));
        const payload = yield* Effect.promise(() =>
          execFilePromise(SECURITY, [
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            secretAccount(STORE, B),
            "-w",
            keychain.path,
          ]),
        );
        yield* Effect.promise(() =>
          execFilePromise(SECURITY, [
            "add-generic-password",
            "-U",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            secretAccount(STORE, A),
            "-w",
            payload.stdout.trim(),
            keychain.path,
          ]),
        );
        return {
          rewritten: yield* Effect.flip(store.put(A, Redacted.make(SECRET))),
          swapped: yield* Effect.flip(store.get(A)),
          untouched: Redacted.value(yield* store.get(B)),
        };
      }),
    );

    expect(result.swapped.message).toContain("integrity");
    expect(JSON.stringify(result.swapped)).not.toContain(OTHER);
    expect(result.rewritten.message).toContain("integrity");
    expect(result.untouched).toBe(OTHER);
  });

  it.skipIf(guiSession)(
    "reports a locked keychain, then reads again once it is unlocked",
    async () => {
      const result = await scoped((manager, keychain) =>
        Effect.gen(function* () {
          const store = yield* storeOver(manager, keychain);
          yield* store.put(A, Redacted.make(SECRET));
          yield* Effect.promise(() =>
            execFilePromise(SECURITY, ["lock-keychain", keychain.path]),
          );
          const read = yield* Effect.flip(store.get(A));
          const write = yield* Effect.flip(store.put(B, Redacted.make(OTHER)));
          yield* Effect.promise(() =>
            execFilePromise(SECURITY, [
              "unlock-keychain",
              "-p",
              PASSWORD,
              keychain.path,
            ]),
          );
          return { read, value: Redacted.value(yield* store.get(A)), write };
        }),
      );

      expect(result.read.message).toContain("locked");
      expect(result.write.message).toContain("locked");
      expect([result.read.retryable, result.write.retryable]).toEqual([
        false,
        false,
      ]);
      expect(result.value).toBe(SECRET);
    },
  );

  it.runIf(guiSession && process.env.GITHUB_ACTIONS === "true")(
    "ends a call held at an unlock prompt as a failure at the deadline, and exposes nothing",
    async () => {
      const failures = await scoped((manager, keychain) =>
        Effect.gen(function* () {
          const store = yield* storeOver(manager, keychain);
          yield* store.put(A, Redacted.make(SECRET));
          yield* Effect.promise(() =>
            execFilePromise(SECURITY, ["lock-keychain", keychain.path]),
          );
          return yield* Effect.all(
            [
              Effect.flip(store.get(A)),
              Effect.flip(store.put(B, Redacted.make(OTHER))),
            ],
            { concurrency: "unbounded" },
          );
        }),
      );

      expect(failures).toMatchObject([
        { code: "storage_failed" },
        { code: "storage_failed" },
      ]);
      expect(JSON.stringify(failures)).not.toContain(SECRET);
    },
    HELD_CALL_TEST_TIMEOUT_MILLISECONDS,
  );

  it("sends a reset keychain to recovery without a retry, and stores nothing in another keychain", async () => {
    const commands: string[] = [];
    const result = await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const real = yield* makeKeychainRunner(manager);
        const store = yield* storeOver(manager, keychain, {
          run: (command) => {
            commands.push(command.split(" ")[0] ?? "");
            return real(command);
          },
        });
        yield* store.put(A, Redacted.make(SECRET));
        yield* Effect.promise(() =>
          execFilePromise(SECURITY, ["delete-keychain", keychain.path]),
        );
        commands.length = 0;
        return {
          read: yield* Effect.flip(store.get(A)),
          write: yield* Effect.flip(store.put(B, Redacted.make(OTHER))),
        };
      }),
    );

    expect(result.read).toMatchObject({
      code: "storage_failed",
      retryable: false,
    });
    expect(result.read.message).toContain("reset");
    expect(result.write).toMatchObject({
      code: "storage_failed",
      retryable: false,
    });
    expect(result.write.message).toContain("missing");
    expect(commands).toEqual(["find-generic-password", "show-keychain-info"]);
  });

  it("reconciles a reply lost after the real add and never adds twice", async () => {
    const commands: string[] = [];
    const result = await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const real = yield* makeKeychainRunner(manager);
        let dropped = false;
        const losing: KeychainRun = (command) => {
          commands.push(command.split(" ")[0] ?? "");
          return real(command).pipe(
            Effect.flatMap((reply) =>
              !dropped && command.startsWith("add-")
                ? ((dropped = true),
                  Effect.fail(new KeychainFailure({ problem: "timeout" })))
                : Effect.succeed(reply),
            ),
          );
        };
        const store = yield* storeOver(manager, keychain, { run: losing });
        return yield* putAndGet(store, A, SECRET);
      }),
    );

    expect(result).toEqual({ custody: "stored", value: SECRET });
    expect(commands).toEqual([
      "show-keychain-info",
      "add-generic-password",
      "find-generic-password",
      "find-generic-password",
    ]);
  });

  it("runs the tool only as the secret-store owner, with no secret in argv or environment", async () => {
    const requests: ProcessResourceLaunchRequest[] = [];
    await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const recording: ProcessResourceManagerService = {
          ...manager,
          spawn: (request) => {
            requests.push(request);
            return manager.spawn(request);
          },
        };
        const store = yield* storeOver(recording, keychain);
        yield* putAndGet(store, A, SECRET);
      }),
    );

    expect(
      requests.map((request) => ({
        arguments_: request.arguments_,
        environment: request.environment,
        executable: request.executable,
        ownerKind: request.owner.kind,
        standardInput: request.standardInput,
      })),
    ).toEqual(
      Array.from({ length: 4 }, () => ({
        arguments_: ["-i"],
        environment: {},
        executable: SECURITY,
        ownerKind: "secret-store",
        standardInput: "pipe",
      })),
    );
    expect(JSON.stringify(requests)).not.toContain(SECRET);
  });

  it("keeps a canary secret out of logs, telemetry, process metadata and errors", async () => {
    const lines: string[] = [];
    const notes = {
      helpers: [] as (readonly string[])[],
      metadata: [] as string[],
    };
    const commands: string[] = [];
    const telemetry = makeTelemetryLayer({
      component: "secret-canary",
      flushWindow: "1 hour",
      write: (batch) =>
        Effect.sync(() => {
          lines.push(...batch);
        }),
    });
    const result = await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const real = yield* makeKeychainRunner(noteProcess(manager, notes));
        const recording: KeychainRun = (command) => {
          commands.push(command);
          return real(command);
        };
        const store = yield* storeOver(manager, keychain, { run: recording });
        yield* store.put(A, Redacted.make(CANARY));
        yield* store.get(A);
        yield* store.put(A, Redacted.make(NEXT_CANARY));
        const stored = yield* Effect.promise(() =>
          execFilePromise(SECURITY, [
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            secretAccount(STORE, A),
            "-w",
            keychain.path,
          ]),
        );
        yield* Effect.promise(() =>
          execFilePromise(SECURITY, ["delete-keychain", keychain.path]),
        );
        const failed = yield* Effect.flip(store.put(B, Redacted.make(CANARY)));
        yield* Effect.logError("maia.secret.canary.failed", failed);
        return { failed, payload: stored.stdout.trim() };
      }).pipe(Effect.withSpan("secret.canary"), Effect.provide(telemetry)),
    );

    const submitted = commands
      .filter((command) => command.startsWith("add-generic-password "))
      .map((command) => / -w (\S+) /u.exec(command)?.[1] ?? "");
    const surfaces = {
      error: JSON.stringify([result.failed.code, result.failed.message]),
      helpers: notes.helpers.flat().join("\n"),
      metadata: notes.metadata.join("\n"),
      telemetry: lines.join("\n"),
    };
    const secrets = [CANARY, NEXT_CANARY, result.payload, ...submitted];
    const leaks = Object.entries(surfaces).flatMap(([name, text]) =>
      secrets.flatMap((secret, index) =>
        text.includes(secret) ? [`${name} holds secret ${String(index)}`] : [],
      ),
    );
    expect(leaks).toEqual([]);
    expect(commands).toHaveLength(8);
    expect(submitted).toHaveLength(2);
    expect(new Set(submitted).size).toBe(2);
    expect(submitted).not.toContain("");
    expect(surfaces.telemetry).toContain("KeychainSecretStore.put");
    expect(surfaces.telemetry).toContain("maia.secret.canary.failed");
    expect(result.failed.message).toContain("missing");
    expect(notes.metadata).toHaveLength(commands.length);
    expect(notes.helpers.map((entries) => entries.length)).toEqual(
      commands.map(() => 1),
    );
    expect(
      notes.helpers.flat().every((entry) => entry.startsWith(`${SECURITY} -i`)),
    ).toBe(true);
  });

  /** 24 keys fill the dump past the output cap; each put launches the tool three times, four puts at a time. */
  it(
    "returns no tool text in a failure, and bounds output",
    async () => {
      const result = await scoped((manager, keychain) =>
        Effect.gen(function* () {
          const run = yield* makeKeychainRunner(manager);
          const store = yield* storeOver(manager, keychain);
          yield* Effect.forEach(
            Array.from(
              { length: 24 },
              (_unused, index) => `connection_${String(index)}`,
            ),
            (id) => store.put(gatewayKeyRef(id), Redacted.make(SECRET)),
            { concurrency: 4 },
          );
          const rejected = yield* run(`bogus-command ${SECRET}\n`);
          const flooded = yield* Effect.flip(
            run(`dump-keychain "${keychain.path}"\n`),
          );
          return { flooded, rejected };
        }),
      );

      expect(result.rejected).toEqual({ exitCode: 1, stdout: "" });
      expect(result.flooded).toMatchObject({ problem: "output_limit" });
      expect(JSON.stringify(result.flooded)).not.toContain(KEYCHAIN_SERVICE);
    },
    LAUNCH_HEAVY_TEST_TIMEOUT_MILLISECONDS,
  );

  it("keeps a selected profile managed across restarts and never falls back to files after a reset", async () => {
    const state = await mkdtemp(join(fixture.root, "profile state "));
    const local = makeMemorySecretStore();
    try {
      const result = await scoped((manager, keychain) => {
        const select = (mode?: "local" | "managed") =>
          selectSecretStore({
            accountsDirectory: join(state, "accounts"),
            keychainPath: keychain.path,
            local,
            managed: {
              keychain: keychainStoreFor(manager),
              systemdCreds: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "configuration_invalid",
                    "A Keychain profile never opens systemd-creds.",
                  ),
                ),
            },
            platform: "darwin",
            stateDirectory: state,
          }).pipe(
            Effect.provide([
              NodeFileSystem.layer,
              NodeCrypto.layer,
              Layer.succeed(CurrentNodeSettings, {
                ...defaultNodeSettings,
                ...(mode === undefined ? {} : { secretStore: mode }),
              }),
            ]),
          );
        return Effect.gen(function* () {
          const first = yield* select("managed");
          const stored = yield* first.put(A, Redacted.make(SECRET));
          const restarted = yield* select();
          const kept = Redacted.value(yield* restarted.get(A));
          yield* Effect.promise(async () => {
            await execFilePromise(SECURITY, ["delete-keychain", keychain.path]);
            await createKeychainFile(keychain.path);
            await execFilePromise(SECURITY, [
              "unlock-keychain",
              "-p",
              PASSWORD,
              keychain.path,
            ]);
          });
          const afterReset = yield* select();
          return {
            kept,
            lost: yield* Effect.flip(afterReset.get(A)),
            stillManaged: afterReset !== local,
            stored,
          };
        });
      });

      expect(result.stored).toBe("stored");
      expect(result.kept).toBe(SECRET);
      expect(result.stillManaged).toBe(true);
      expect(result.lost.message).toContain("reset");
      expect(result.lost.retryable).toBe(false);
      expect(await readdir(state)).toEqual(["secret-store.json"]);
    } finally {
      await rm(state, { force: true, recursive: true });
    }
  });

  it("stops the tool and leaves nothing running when the caller is interrupted after the tool holds its command", async () => {
    const counts = await scoped((manager, keychain) =>
      Effect.gen(function* () {
        const delivered = yield* Deferred.make<true>();
        const parked = afterWrite(manager, () =>
          Deferred.succeed(delivered, true).pipe(Effect.andThen(Effect.never)),
        );
        const run = yield* makeKeychainRunner(parked);
        const fiber = yield* Effect.forkChild(
          run(`find-generic-password -s s -a a -w "${keychain.path}"\n`),
        );
        yield* Deferred.await(delivered);
        const running = yield* manager.activeCount;
        yield* Fiber.interrupt(fiber);
        yield* waitForActiveCount(manager, 0);
        return { running, stopped: yield* manager.activeCount };
      }),
    );

    expect(counts).toEqual({ running: 1, stopped: 0 });
  });
});
