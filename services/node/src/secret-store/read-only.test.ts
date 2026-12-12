import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { ConfigProvider, Effect, Layer, Redacted, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  createSecretStoreMarker,
  SECRET_STORE_MARKER_FILE,
  type SecretStoreMarker,
} from "./marker.js";
import {
  makeGatewayEnvironmentSecretStore,
  openReadOnlyProfileSecretStore,
} from "./read-only.js";
import { gatewayKeyRef, type SecretStoreService } from "./service.js";
import { makeSystemdCredsSecretStore } from "./systemd-creds.js";
import { ToolFailure, type ToolRun } from "./tool-runner.js";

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
