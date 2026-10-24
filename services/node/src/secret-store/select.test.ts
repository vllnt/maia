import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  ConfigProvider,
  type Crypto,
  Effect,
  type FileSystem,
  Layer,
  Redacted,
} from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { faultyFileSystem } from "../testing/faulty-file-system.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";

import { SECRET_STORE_MARKER_FILE, type SecretStoreMarker } from "./marker.js";
import {
  secretStoreLayer,
  type SecretStoreSelection,
  selectSecretStore,
} from "./select.js";
import {
  gatewayKeyRef,
  SecretStore,
  type SecretStoreService,
} from "./service.js";

const KEYCHAIN = "/Users/someone/Library/Keychains/login.keychain-db";
const KEY = Redacted.make("sk-select-secret-0123456789");

let stateDirectory = "";

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), "maia-select-"));
});

afterEach(async () => {
  await rm(stateDirectory, { force: true, recursive: true });
});

/** Supplies `MAIA_SECRET_STORE` through a ConfigProvider instead of the environment. */
const withMode = (mode?: string) =>
  Effect.provide(
    ConfigProvider.layer(
      ConfigProvider.fromUnknown(
        mode === undefined ? {} : { ["MAIA_SECRET_STORE"]: mode },
      ),
    ),
  );

const accountsDirectory = (): string => join(stateDirectory, "accounts");
const markerPath = (): string => join(stateDirectory, SECRET_STORE_MARKER_FILE);

type Platform = Crypto.Crypto | FileSystem.FileSystem;

type Select = (options?: {
  readonly mode?: string;
  readonly platform?: NodeJS.Platform;
}) => Effect.Effect<SecretStoreService, NodeRuntimeError, Platform>;

type Intent = "activate" | "open";

type Harness = {
  /** The intent each start of the Linux backend received. */
  readonly intents: Intent[];
  readonly local: SecretStoreService;
  readonly markers: SecretStoreMarker[];
  readonly markerSeenAtPut: boolean[];
  /** The same selection, reached through the `SecretStore` service. */
  readonly provided: Select;
  readonly select: Select;
};

/** Both backends fail, as a host without its tool does. */
const unusableBackends = (): SecretStoreSelection["managed"] => ({
  keychain: () =>
    Effect.fail(makeNodeRuntimeError("configuration_invalid", "unusable")),
  systemdCreds: () =>
    Effect.fail(makeNodeRuntimeError("configuration_invalid", "unusable")),
});

/** A selection whose managed backends are memory stores that note whether the marker came first. */
const harness = (): Harness => {
  const local = makeMemorySecretStore();
  const markers: SecretStoreMarker[] = [];
  const intents: Intent[] = [];
  const markerSeenAtPut: boolean[] = [];
  const managed = makeMemorySecretStore();
  const watched = (marker: SecretStoreMarker): SecretStoreService => {
    markers.push(marker);
    return {
      ...managed,
      put: (ref, value) =>
        Effect.suspend(() => {
          markerSeenAtPut.push(existsSync(markerPath()));
          return managed.put(ref, value);
        }),
    };
  };
  const selection = (platform: NodeJS.Platform): SecretStoreSelection => ({
    accountsDirectory: accountsDirectory(),
    keychainPath: KEYCHAIN,
    local,
    managed: {
      keychain: (marker) => Effect.sync(() => watched(marker)),
      systemdCreds: (marker, intent) =>
        Effect.sync(() => {
          intents.push(intent);
          return watched(marker);
        }),
    },
    platform,
    stateDirectory,
  });
  const select: Select = ({ mode, platform = "darwin" } = {}) =>
    selectSecretStore(selection(platform)).pipe(withMode(mode));
  const provided: Select = ({ mode, platform = "darwin" } = {}) =>
    SecretStore.pipe(
      Effect.provide(secretStoreLayer(selection(platform))),
      withMode(mode),
    );
  return { intents, local, markers, markerSeenAtPut, provided, select };
};

const platformLayer = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Platform>,
): Promise<TValue> => Effect.runPromise(Effect.provide(effect, platformLayer));

const refusal = (
  effect: Effect.Effect<SecretStoreService, NodeRuntimeError, Platform>,
): Promise<NodeRuntimeError> => run(Effect.flip(effect));

describe("secret store selection", () => {
  it("keeps today's owner-private files when nothing asks for managed storage", async () => {
    const { local, select } = harness();

    expect(await run(select())).toBe(local);
    expect(await run(select({ mode: "local" }))).toBe(local);
    expect(existsSync(markerPath())).toBe(false);
  });

  it("refuses a mode it does not know", async () => {
    const error = await refusal(harness().select({ mode: "keychain" }));

    expect(error.code).toBe("configuration_invalid");
    expect(existsSync(markerPath())).toBe(false);
  });

  it("chooses managed storage on a fresh profile and records it before any secret write", async () => {
    const { markers, markerSeenAtPut, select } = harness();

    const store = await run(select({ mode: "managed" }));
    await run(store.put(gatewayKeyRef("connection_a"), KEY));

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      backend: "keychain",
      keychainPath: KEYCHAIN,
      version: 1,
    });
    expect(markerSeenAtPut).toEqual([true]);
    expect(existsSync(markerPath())).toBe(true);
  });

  it("accepts an accounts directory that holds no Connection", async () => {
    await mkdir(accountsDirectory());

    await run(harness().select({ mode: "managed" }));

    expect(existsSync(markerPath())).toBe(true);
  });

  it("refuses to convert a profile that already holds a Connection", async () => {
    await mkdir(join(accountsDirectory(), "connection_existing"), {
      recursive: true,
    });
    const { markers, select } = harness();

    const error = await refusal(select({ mode: "managed" }));

    expect(error.code).toBe("configuration_invalid");
    expect(error.message).toContain("fresh");
    expect(existsSync(markerPath())).toBe(false);
    expect(markers).toEqual([]);
  });

  it("chooses systemd-creds on a fresh Linux profile, activates it, and records it before any secret write", async () => {
    const { intents, markers, markerSeenAtPut, select } = harness();

    const store = await run(select({ mode: "managed", platform: "linux" }));
    await run(store.put(gatewayKeyRef("connection_a"), KEY));

    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      backend: "systemd-creds",
      directory: join(stateDirectory, "secret-store"),
      version: 1,
    });
    expect(markers[0]).not.toHaveProperty("keychainPath");
    expect(intents).toEqual(["activate"]);
    expect(markerSeenAtPut).toEqual([true]);
    expect(existsSync(markerPath())).toBe(true);
  });

  it("refuses managed storage on a platform with neither store", async () => {
    const { markers, select } = harness();

    const error = await refusal(select({ mode: "managed", platform: "win32" }));

    expect(error.code).toBe("configuration_invalid");
    expect(error.message).toContain("macOS");
    expect(error.message).toContain("Linux");
    expect(existsSync(markerPath())).toBe(false);
    expect(markers).toEqual([]);
  });

  it.each(["darwin", "linux"] as const)(
    "writes no marker when the managed backend cannot start on %s",
    async (platform) => {
      const error = await refusal(
        selectSecretStore({
          accountsDirectory: accountsDirectory(),
          keychainPath: KEYCHAIN,
          local: makeMemorySecretStore(),
          managed: unusableBackends(),
          platform,
          stateDirectory,
        }).pipe(withMode("managed")),
      );

      expect(error.message).toBe("unusable");
      expect(existsSync(markerPath())).toBe(false);
    },
  );

  it("exposes no store when the marker's directory sync fails, and the next start finds the marker it left", async () => {
    const { markers, select } = harness();

    const error = await Effect.runPromise(
      Effect.flip(select({ mode: "managed" })).pipe(
        Effect.provide(
          Layer.provideMerge(
            faultyFileSystem({ method: "sync", path: /maia-select-[^/]*$/u }),
            platformLayer,
          ),
        ),
      ),
    );
    await run(select({ mode: "managed" }));

    expect(error.code).toBe("storage_failed");
    expect(existsSync(markerPath())).toBe(true);
    expect(markers).toHaveLength(2);
    expect(markers[1]).toEqual(markers[0]);
  });

  describe("as the SecretStore service", () => {
    it("provides local files until managed storage is chosen", async () => {
      const { local, markers, provided } = harness();

      expect(await run(provided())).toBe(local);
      expect(markers).toEqual([]);
    });

    it("provides the managed store of a fresh profile and of every restart", async () => {
      const { local, markers, provided } = harness();

      const first = await run(provided({ mode: "managed" }));
      const restarted = await run(provided());

      expect(first).not.toBe(local);
      expect(restarted).not.toBe(local);
      expect(markers).toHaveLength(2);
      expect(existsSync(markerPath())).toBe(true);
    });

    it("fails the service with the typed error of an unusable marker", async () => {
      const { provided } = harness();
      await writeFile(markerPath(), "garbage", { mode: 0o600 });

      const error = await refusal(provided());

      expect(error.code).toBe("storage_corrupt");
    });
  });

  describe("after managed storage was chosen", () => {
    it("stays managed on every restart with the same store identity", async () => {
      const { local, markers, select } = harness();
      await run(select({ mode: "managed" }));

      const restarted = await run(select());
      const again = await run(select({ mode: "managed" }));

      expect(restarted).not.toBe(local);
      expect(again).not.toBe(local);
      expect(markers).toHaveLength(3);
      expect(new Set(markers.map(({ storeId }) => storeId)).size).toBe(1);
    });

    it("stays managed after a Connection exists", async () => {
      const { local, select } = harness();
      await run(select({ mode: "managed" }));
      await mkdir(join(accountsDirectory(), "connection_a"), {
        recursive: true,
      });

      expect(await run(select())).not.toBe(local);
    });

    it("never goes back to local files", async () => {
      const { select } = harness();
      await run(select({ mode: "managed" }));

      const error = await refusal(select({ mode: "local" }));

      expect(error.code).toBe("configuration_invalid");
      expect(error.message).toContain("managed");
    });

    it("fails closed on a marker it cannot read instead of using local files", async () => {
      const { select } = harness();
      await run(select({ mode: "managed" }));
      await rm(markerPath());
      await writeFile(markerPath(), "garbage", { mode: 0o600 });

      const error = await refusal(select());

      expect(error.code).toBe("storage_corrupt");
    });

    it("fails closed on a link to nothing in the marker's place instead of using local files", async () => {
      const { local, select } = harness();
      await run(select({ mode: "managed" }));
      await rm(markerPath());
      await symlink(join(stateDirectory, "gone.json"), markerPath());

      const error = await refusal(select());

      expect(error.code).toBe("storage_corrupt");
      expect(error).not.toBe(local);
    });

    it("refuses a marker on a platform without the Keychain", async () => {
      const { markers, select } = harness();
      await run(select({ mode: "managed" }));

      const error = await refusal(select({ platform: "linux" }));

      expect(error.code).toBe("configuration_invalid");
      expect(error.message).toContain("macOS");
      expect(markers).toHaveLength(1);
    });

    it("opens a systemd-creds marker without activating it again, on every restart", async () => {
      const { intents, local, markers, select } = harness();
      await run(select({ mode: "managed", platform: "linux" }));

      const restarted = await run(select({ platform: "linux" }));
      const again = await run(select({ mode: "managed", platform: "linux" }));

      expect(restarted).not.toBe(local);
      expect(again).not.toBe(local);
      expect(intents).toEqual(["activate", "open", "open"]);
      expect(new Set(markers.map(({ storeId }) => storeId)).size).toBe(1);
    });

    it("refuses a systemd-creds marker on macOS and never opens the backend", async () => {
      const { intents, markers, select } = harness();
      await run(select({ mode: "managed", platform: "linux" }));

      const error = await refusal(select({ platform: "darwin" }));

      expect(error.code).toBe("configuration_invalid");
      expect(error.message).toContain("systemd-creds");
      expect(error.message).toContain("Linux");
      expect(markers).toHaveLength(1);
      expect(intents).toEqual(["activate"]);
    });

    it("keeps the marker and fails the start when the backend cannot open, instead of using local files", async () => {
      const { select } = harness();
      await run(select({ mode: "managed", platform: "linux" }));
      const before = await readFile(markerPath(), "utf8");

      const error = await refusal(
        selectSecretStore({
          accountsDirectory: accountsDirectory(),
          keychainPath: KEYCHAIN,
          local: makeMemorySecretStore(),
          managed: unusableBackends(),
          platform: "linux",
          stateDirectory,
        }),
      );

      expect(error.message).toBe("unusable");
      expect(await readFile(markerPath(), "utf8")).toBe(before);
    });

    it("never goes back to local files on Linux either", async () => {
      const { select } = harness();
      await run(select({ mode: "managed", platform: "linux" }));

      const error = await refusal(select({ mode: "local", platform: "linux" }));

      expect(error.code).toBe("configuration_invalid");
      expect(error.message).toContain("managed");
    });

    it("does not count a deleted marker as recovery", async () => {
      const { select } = harness();
      await run(select({ mode: "managed" }));
      await mkdir(join(accountsDirectory(), "connection_a"), {
        recursive: true,
      });
      await rm(markerPath());

      const error = await refusal(select({ mode: "managed" }));

      expect(error.message).toContain("fresh");
      expect(existsSync(markerPath())).toBe(false);
    });
  });
});
