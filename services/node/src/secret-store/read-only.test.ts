import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import {
  ConfigProvider,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Sink,
  Stream,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  createSecretStoreMarker,
  SECRET_STORE_MARKER_FILE,
  type SecretStoreMarker,
} from "./credentials/index.js";
import { gatewayKeyRef, type SecretStoreService } from "./credentials/index.js";
import { ToolFailure, type ToolRun } from "./credentials/index.js";
import { makeKeychainSecretStore } from "./keychain/index.js";
import {
  keychainReadRun,
  makeGatewayEnvironmentSecretStore,
  openReadOnlyProfileSecretStore,
} from "./read-only.js";
import { makeSystemdCredsSecretStore } from "./systemd/index.js";

/** Credential-shaped values built from plainly fake parts. */
const KEY = ["fake", "gateway", "key", "0123456789"].join("-");
const ROTATED = ["fake", "rotated", "key", "0123456789"].join("-");
const CONNECTION = "conn_fake";
const REF = gatewayKeyRef(CONNECTION);
const STORE_ID = "store_0123456789abcdef";
const VARIABLE = "MAIA_GATEWAY_API_KEY_TEST";

const platform = Layer.mergeAll(
  NodeCrypto.layer,
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

/** A local store that answers one key and records every write a caller attempts. */
const localStore = () => {
  const writes: string[] = [];
  const store: SecretStoreService = {
    get: (ref) =>
      ref.id === CONNECTION
        ? Effect.succeed(Redacted.make(KEY))
        : Effect.fail(makeNodeRuntimeError("storage_failed", "No such key.")),
    holdsNamedSecrets: false,
    maximumBytes: 4096,
    put: (ref) =>
      Effect.sync(() => writes.push(ref.id)).pipe(Effect.as("stored" as const)),
  };
  return { store, writes };
};

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-read-only-"));
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const open = (
  local: SecretStoreService,
  host: NodeJS.Platform,
  stateDirectory = directory,
) =>
  Effect.runPromise(
    openReadOnlyProfileSecretStore({
      local,
      platform: host,
      stateDirectory,
    }).pipe(Effect.provide(platform)),
  );

const failureOf = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(Effect.flip(effect));

const writeMarker = (marker: SecretStoreMarker) =>
  Effect.runPromise(
    createSecretStoreMarker(directory, marker).pipe(Effect.provide(platform)),
  );

const KEYCHAIN: SecretStoreMarker = {
  backend: "keychain",
  keychainPath: "/nonexistent/maia-test.keychain-db",
  storeId: STORE_ID,
  version: 1,
};

const credsMarker = (credentials: string): SecretStoreMarker => ({
  backend: "systemd-creds",
  directory: credentials,
  storeId: STORE_ID,
  version: 1,
});

describe("a read-only profile secret store", () => {
  it("reads owner-private files on a profile with no marker and never writes", async () => {
    const local = localStore();
    const store = await open(local.store, "linux");

    expect(Redacted.value(await Effect.runPromise(store.get(REF)))).toBe(KEY);
    const refused = await failureOf(store.put(REF, Redacted.make(KEY)));
    expect(refused.code).toBe("configuration_invalid");
    expect(refused.message).not.toContain(KEY);
    expect(local.writes).toEqual([]);
    expect(store.holdsNamedSecrets).toBe(false);
    expect(await readdir(directory)).toEqual([]);
  });

  it("fails closed on a marker for another host, a corrupt marker or a link", async () => {
    const local = localStore();
    await writeMarker(KEYCHAIN);
    const keychainOnLinux = await failureOf(
      openReadOnlyProfileSecretStore({
        local: local.store,
        platform: "linux",
        stateDirectory: directory,
      }).pipe(Effect.provide(platform)),
    );
    await rm(join(directory, SECRET_STORE_MARKER_FILE));
    await writeMarker(credsMarker(join(directory, "secret-store")));
    const credsOnMac = await failureOf(
      openReadOnlyProfileSecretStore({
        local: local.store,
        platform: "darwin",
        stateDirectory: directory,
      }).pipe(Effect.provide(platform)),
    );
    await rm(join(directory, SECRET_STORE_MARKER_FILE));
    await writeFile(join(directory, SECRET_STORE_MARKER_FILE), "{", {
      mode: 0o600,
    });
    const corrupt = await failureOf(
      openReadOnlyProfileSecretStore({
        local: local.store,
        platform: "linux",
        stateDirectory: directory,
      }).pipe(Effect.provide(platform)),
    );
    await rm(join(directory, SECRET_STORE_MARKER_FILE));
    await symlink(
      join(directory, "elsewhere.json"),
      join(directory, SECRET_STORE_MARKER_FILE),
    );
    const linked = await failureOf(
      openReadOnlyProfileSecretStore({
        local: local.store,
        platform: "linux",
        stateDirectory: directory,
      }).pipe(Effect.provide(platform)),
    );

    expect(keychainOnLinux.message).toContain("needs macOS");
    expect(credsOnMac.message).toContain("needs Linux");
    expect(corrupt.code).not.toBe("ok");
    expect(linked.code).not.toBe("ok");
    expect(await readdir(directory)).toEqual([SECRET_STORE_MARKER_FILE]);
    expect(local.writes).toEqual([]);
  });

  it("opens a systemd-creds profile without creating its directory", async () => {
    const credentials = join(directory, "secret-store");
    await writeMarker(credsMarker(credentials));

    const missing = await failureOf(
      openReadOnlyProfileSecretStore({
        local: localStore().store,
        platform: "linux",
        stateDirectory: directory,
      }).pipe(Effect.provide(platform)),
    );

    expect(missing.code).toBe("storage_failed");
    expect(await readdir(directory)).toEqual([SECRET_STORE_MARKER_FILE]);
  });

  it("opens a systemd-creds profile without touching a writer's temporary file", async () => {
    const credentials = join(directory, "secret-store");
    const temporary = `${"0".repeat(64)}.cred.0f8b2c64-5d1e-4a37-9c02-6b7e8d9a1c35.tmp`;
    await mkdir(credentials, { mode: 0o700 });
    await writeFile(join(credentials, temporary), "cGVuZGluZw==\n", {
      mode: 0o600,
    });
    await writeMarker(credsMarker(credentials));

    await open(localStore().store, "linux");

    expect(await readdir(credentials)).toEqual([temporary]);
    expect(await readFile(join(credentials, temporary), "utf8")).toBe(
      "cGVuZGluZw==\n",
    );
  });

  it.skipIf(process.platform === "darwin")(
    "fails a Keychain read closed where the security tool is absent",
    async () => {
      await writeMarker(KEYCHAIN);
      const store = await open(localStore().store, "darwin");

      const refused = await failureOf(store.get(REF));

      expect(refused.code).toBe("storage_failed");
      expect(refused.message).toContain("security tool is unavailable");
      expect(await readdir(directory)).toEqual([SECRET_STORE_MARKER_FILE]);
    },
  );
});

/** What one synthetic `security -i` answers: exit code and standard output. */
type SecurityReply = { readonly exitCode: number; readonly stdout: string };

/** A synthetic keychain: items by account, answering the commands `security -i` reads from stdin. */
const fakeKeychain = () => {
  const items = new Map<string, string>();
  const answer = (command: string): SecurityReply => {
    const account = /-a (\S+)/u.exec(command)?.[1] ?? "";
    if (command.startsWith("add-generic-password ")) {
      items.set(account, /-w (\S+)/u.exec(command)?.[1] ?? "");
      return { exitCode: 0, stdout: "" };
    }
    const item = items.get(account);
    if (!command.startsWith("find-generic-password "))
      return { exitCode: 0, stdout: "" };
    return item === undefined
      ? { exitCode: 44, stdout: "" }
      : { exitCode: 0, stdout: `${item}\n` };
  };
  return { answer, items };
};

type Spawned = {
  readonly args: unknown;
  readonly command: string;
  readonly cwd: unknown;
  readonly environment: unknown;
  readonly extendEnvironment: unknown;
  readonly input: string;
};

type FakeProcess = {
  readonly exitStatus: Effect.Effect<Spawner.ExitStatus>;
  readonly stdout: Stream.Stream<Uint8Array>;
};

const exited = (stdout: Stream.Stream<Uint8Array>, code = 0): FakeProcess => ({
  exitStatus: Effect.succeed<Spawner.ExitStatus>({
    _tag: "Exited",
    code: Spawner.ExitCode(code),
  }),
  stdout,
});

/** A process spawner that records each launch and answers it without starting a process. */
const fakeSpawner = (reply: (input: string) => FakeProcess) => {
  const spawned: Spawned[] = [];
  const layer = Layer.succeed(
    Spawner.ChildProcessSpawner,
    Spawner.make((command) =>
      Effect.gen(function* () {
        if (command._tag !== "StandardCommand")
          return yield* Effect.die(
            "The store runs one command, never a pipeline.",
          );
        const { cwd, env, extendEnv, stdin } = command.options;
        const input = Stream.isStream(stdin)
          ? yield* stdin.pipe(
              Stream.decodeText(),
              Stream.mkString,
              Effect.orDie,
            )
          : "";
        spawned.push({
          args: command.args,
          command: command.command,
          cwd,
          environment: env,
          extendEnvironment: extendEnv,
          input,
        });
        const { exitStatus, stdout } = reply(input);
        return Spawner.makeHandle({
          all: Stream.empty,
          exitCode: Effect.succeed(Spawner.ExitCode(0)),
          exitStatus,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          pid: Spawner.ProcessId(1),
          stderr: Stream.empty,
          stdin: Sink.drain,
          stdout,
          unref: Effect.succeed(Effect.void),
        });
      }),
    ),
  );
  return { layer, spawned };
};

const text = (value: string) => Stream.make(new TextEncoder().encode(value));

/** Opens the profile's Keychain store for reads on a macOS host, over the given spawner. */
const openKeychainStore = (spawner: Layer.Layer<Spawner.ChildProcessSpawner>) =>
  Effect.runPromise(
    openReadOnlyProfileSecretStore({
      local: localStore().store,
      platform: "darwin",
      stateDirectory: directory,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(NodeCrypto.layer, NodeFileSystem.layer, spawner),
      ),
    ),
  );

describe("a read-only Keychain profile over a synthetic security tool", () => {
  it("reads an item through `security -i` alone, with an empty environment", async () => {
    const keychain = fakeKeychain();
    const writer = await Effect.runPromise(
      makeKeychainSecretStore({
        keychainPath: KEYCHAIN.keychainPath,
        run: (command) => Effect.succeed(keychain.answer(command)),
        storeId: STORE_ID,
      }),
    );
    await Effect.runPromise(writer.put(REF, Redacted.make(KEY)));
    await writeMarker(KEYCHAIN);
    const tool = fakeSpawner((input) => {
      const { exitCode, stdout } = keychain.answer(input);
      return exited(text(stdout), exitCode);
    });

    const store = await openKeychainStore(tool.layer);
    const read = await Effect.runPromise(store.get(REF));
    const missing = await failureOf(store.get(gatewayKeyRef("conn_other")));

    expect(Redacted.value(read)).toBe(KEY);
    expect(missing.message).toContain("not in the Maia keychain");
    expect(tool.spawned.map(({ input, ...launch }) => launch)).toEqual(
      Array.from({ length: 2 }, () => ({
        args: ["-i"],
        command: "/usr/bin/security",
        cwd: "/",
        environment: {},
        extendEnvironment: false,
      })),
    );
    expect(
      tool.spawned.every(({ input }) =>
        input.startsWith("find-generic-password "),
      ),
    ).toBe(true);
    expect(await readdir(directory)).toEqual([SECRET_STORE_MARKER_FILE]);
  });

  it("refuses every command but a read before the tool runs", async () => {
    const sent: string[] = [];
    const run = keychainReadRun((_tool, input) => {
      sent.push(new TextDecoder().decode(input));
      return Effect.succeed({ exitCode: 0, stdout: Buffer.from("") });
    });
    const commands = [
      'add-generic-password -s maia -a item -w value "/k"\n',
      'delete-generic-password -s maia -a item "/k"\n',
      'show-keychain-info "/k"\n',
      'find-generic-password -s maia -a item -w "/k"\n',
    ];

    const outcomes = await Promise.all(
      commands.map((command) =>
        Effect.runPromise(
          run(command).pipe(
            Effect.match({
              onFailure: ({ problem }) => problem,
              onSuccess: () => "ran",
            }),
          ),
        ),
      ),
    );

    expect(outcomes).toEqual([
      "tool_unavailable",
      "tool_unavailable",
      "tool_unavailable",
      "ran",
    ]);
    expect(sent).toEqual([commands[3]]);
  });

  it("fails a read closed past the output cap", async () => {
    await writeMarker(KEYCHAIN);
    const tool = fakeSpawner(() =>
      exited(Stream.make(new Uint8Array(16 * 1024 + 1))),
    );

    const store = await openKeychainStore(tool.layer);
    const refused = await failureOf(store.get(REF));

    expect(refused.code).toBe("storage_failed");
    expect(refused.message).toContain("more than its output limit");
  });

  it("fails a read closed when the tool never answers", async () => {
    await writeMarker(KEYCHAIN);
    const started = Effect.runSync(Deferred.make<boolean>());
    const tool = fakeSpawner(() => ({
      exitStatus: Effect.never,
      stdout: Stream.fromEffectDrain(Deferred.succeed(started, true)).pipe(
        Stream.concat(Stream.never),
      ),
    }));

    const store = await openKeychainStore(tool.layer);
    const refused = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(Effect.flip(store.get(REF)));
        yield* Deferred.await(started);
        yield* TestClock.adjust(10_000);
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(refused.code).toBe("storage_failed");
    expect(refused.message).toContain("did not answer in time");
    expect(refused.retryable).toBe(true);
  });
});

/** Whether this host can seal systemd-creds credentials as this user. */
const credsReason = (): string | undefined => {
  if (process.platform !== "linux") return "this host is not Linux";
  if (process.getuid?.() === 0) return "the tests run as root";
  try {
    execFileSync(
      "/usr/bin/systemd-creds",
      [
        "--user",
        "--name=maia.secret.v1",
        "--with-key=host",
        "encrypt",
        "-",
        "-",
      ],
      { env: {}, input: "probe", stdio: ["pipe", "ignore", "ignore"] },
    );
    return undefined;
  } catch {
    return "systemd-creds --user did not seal a credential";
  }
};

/** Seals with the real tool, so the store writes the profile's own credential file. */
const sealingRun: ToolRun = (invocation) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* ChildProcess.make(
        "/usr/bin/systemd-creds",
        [...invocation.arguments_],
        {
          env: {},
          extendEnv: false,
          stdin: Stream.make(new Uint8Array(invocation.input)),
          stdout: "pipe",
        },
      );
      const stdout = yield* handle.stdout.pipe(
        Stream.runCollect,
        Effect.map((chunks) => Buffer.concat([...chunks])),
      );
      return { exitCode: Number(yield* handle.exitCode), stdout };
    }),
  ).pipe(
    Effect.mapError(() => new ToolFailure({ problem: "host_failed" })),
    Effect.provide(platform),
  );

describe.skipIf(credsReason() !== undefined)(
  "a read-only systemd-creds profile on this Linux host",
  () => {
    it("opens a sealed key with decrypt alone, never changes the profile and refuses a tampered file", async () => {
      const credentials = join(directory, "secret-store");
      const writer = await Effect.runPromise(
        makeSystemdCredsSecretStore({
          directory: credentials,
          intent: "activate",
          run: sealingRun,
          storeId: STORE_ID,
        }).pipe(Effect.provide(platform)),
      );
      await Effect.runPromise(writer.put(REF, Redacted.make(KEY)));
      await writeMarker(credsMarker(credentials));
      const before = await readdir(credentials);

      const store = await open(localStore().store, "linux");
      const read = await Effect.runPromise(store.get(REF));
      const refused = await failureOf(store.put(REF, Redacted.make(ROTATED)));
      const [file = ""] = before;
      await writeFile(join(credentials, file), "dGFtcGVyZWQ=\n");
      const tampered = await failureOf(store.get(REF));

      expect(Redacted.value(read)).toBe(KEY);
      expect(refused.code).toBe("configuration_invalid");
      expect(tampered.code).toBe("storage_failed");
      expect(tampered.message).not.toContain(KEY);
      expect(await readdir(credentials)).toEqual(before);
      const profile = await readdir(directory);
      expect(profile.toSorted()).toEqual([
        "secret-store",
        SECRET_STORE_MARKER_FILE,
      ]);
    }, 30_000);
  },
);

/** Reads configuration from these variables alone, never the test process's environment. */
const withEnvironment = (variables: Readonly<Record<string, string>>) =>
  Effect.provide(
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: variables })),
  );

describe("an environment-referenced gateway key", () => {
  it("reads the reserved variable on every request and never caches it", async () => {
    const store = await Effect.runPromise(
      makeGatewayEnvironmentSecretStore(CONNECTION, VARIABLE),
    );

    const first = await Effect.runPromise(
      store.get(REF).pipe(withEnvironment({ [VARIABLE]: `${KEY}\n` })),
    );
    const rotated = await Effect.runPromise(
      store.get(REF).pipe(withEnvironment({ [VARIABLE]: ROTATED })),
    );
    const refused = await failureOf(store.put(REF, Redacted.make(KEY)));

    expect(Redacted.value(first)).toBe(KEY);
    expect(Redacted.value(rotated)).toBe(ROTATED);
    expect(refused.code).toBe("configuration_invalid");
  });

  it("fails closed on a missing or malformed value without echoing it", async () => {
    const store = await Effect.runPromise(
      makeGatewayEnvironmentSecretStore(CONNECTION, VARIABLE),
    );
    const malformed = ["short", `${KEY} with spaces`, "x".repeat(4097)];

    const missing = await failureOf(store.get(REF).pipe(withEnvironment({})));
    const refused = await Promise.all(
      malformed.map((value) =>
        failureOf(store.get(REF).pipe(withEnvironment({ [VARIABLE]: value }))),
      ),
    );
    const otherRef = await failureOf(
      store
        .get(gatewayKeyRef("conn_other"))
        .pipe(withEnvironment({ [VARIABLE]: KEY })),
    );

    const unavailable = `The environment variable ${VARIABLE} does not hold one line of 8 to 4096 printable characters.`;
    expect([missing, ...refused].map(({ message }) => message)).toEqual(
      Array.from({ length: 4 }, () => unavailable),
    );
    expect(
      [missing, ...refused, otherRef].filter(({ message }) =>
        message.includes(KEY),
      ),
    ).toEqual([]);
    expect(otherRef.code).toBe("configuration_invalid");
  });

  it("refuses any variable Maia does not reserve for gateway keys", async () => {
    const names = [
      "AWS_SECRET_ACCESS_KEY",
      "MAIA_GATEWAY_API_KEY_lower",
      "PATH",
    ];

    const refused = await Promise.all(
      names.map((name) =>
        failureOf(makeGatewayEnvironmentSecretStore(CONNECTION, name)),
      ),
    );

    expect(refused.map(({ code }) => code)).toEqual(
      names.map(() => "configuration_invalid"),
    );
  });
});

describe("a profile directory that does not exist", () => {
  it("reads as a profile with no marker and creates nothing", async () => {
    const absent = join(directory, "absent");

    const store = await open(localStore().store, "linux", absent);

    expect(Redacted.value(await Effect.runPromise(store.get(REF)))).toBe(KEY);
    expect(await readdir(directory)).toEqual([]);
  });
});
