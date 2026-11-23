import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Connection } from "@maiaos/protocol";
import {
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Option,
  PlatformError,
  Redacted,
} from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  gatewayKeyRef,
  githubKeyRef,
  type SecretRef,
  type SecretStoreService,
} from "../../secret-store/index.js";
import {
  CONTRACT_CONNECTIONS,
  describeSecretStoreContract,
} from "../../testing/secret-store-contract.js";

import {
  GATEWAY_KEY_FILE_NAME,
  makeGatewayFileSecretStore,
  readGatewayAccess,
  readGatewayKey,
  storeGatewayKey,
} from "./secret-file.js";

const KEY = "gw_test_key_0123456789";
let directory = "";
let root = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-gateway-key-"));
  root = join(directory, "connection_gw");
  await mkdir(root, { mode: 0o700 });
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

const store = (key: string) =>
  Effect.runPromise(
    storeGatewayKey(root, Redacted.make(key)).pipe(Effect.provide(platform)),
  );
const read = () =>
  Effect.runPromise(readGatewayKey(root).pipe(Effect.map(Redacted.value)));

const gateway = (path: string): Connection => ({
  configRoot: { kind: "maia-managed", path },
  connectionId: "connection_gw",
  createdAt: "2026-10-02T10:00:00.000Z",
  executor: "gateway",
  gateway: { baseUrl: "https://gateway.example.com" },
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "gw",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-02T10:00:00.000Z",
});

describe("gateway key custody", () => {
  it("stores the key once in an owner-private file and reads it back", async () => {
    await expect(store(KEY)).resolves.toBe("stored");
    const path = join(root, GATEWAY_KEY_FILE_NAME);
    const metadata = await stat(path);
    expect(metadata.mode & 0o777).toBe(0o600);
    expect(await readFile(path, "utf8")).toBe(`${KEY}\n`);
    await expect(read()).resolves.toBe(KEY);
  });

  it("keeps the first key when a retried creation stores again", async () => {
    await store(KEY);
    await expect(store("gw_other_key_0123456789")).resolves.toBe("kept");
    await expect(read()).resolves.toBe(KEY);
  });

  it("stores atomically: concurrent stores keep one key and leave no temporary file", async () => {
    const results = await Promise.all([
      store(KEY),
      store("gw_other_key_0123456789"),
    ]);
    expect(results.toSorted()).toEqual(["kept", "stored"]);
    const first = results[0] === "stored" ? KEY : "gw_other_key_0123456789";
    await expect(read()).resolves.toBe(first);
    expect(await readdir(root)).toEqual([GATEWAY_KEY_FILE_NAME]);
  });

  it("recovers a key linked just before a crash left its temporary file", async () => {
    const temporary = join(root, `${GATEWAY_KEY_FILE_NAME}.crashed.tmp`);
    await writeFile(temporary, `${KEY}\n`, { mode: 0o600 });
    await link(temporary, join(root, GATEWAY_KEY_FILE_NAME));
    const crashedAt = new Date(Date.now() - 5 * 60_000);
    await utimes(temporary, crashedAt, crashedAt);
    await expect(read()).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await expect(store("gw_retry_key_0123456789")).resolves.toBe("kept");
    await expect(read()).resolves.toBe(KEY);
    expect(await readdir(root)).toEqual([GATEWAY_KEY_FILE_NAME]);
  });

  it("leaves a running store's recent temporary file alone", async () => {
    const running = join(root, `${GATEWAY_KEY_FILE_NAME}.running.tmp`);
    await writeFile(running, "partial", { mode: 0o600 });
    await expect(store(KEY)).resolves.toBe("stored");
    const names = await readdir(root);
    expect(names.toSorted()).toEqual(
      [
        GATEWAY_KEY_FILE_NAME,
        `${GATEWAY_KEY_FILE_NAME}.running.tmp`,
      ].toSorted(),
    );
  });

  it("settles eight concurrent stores of one command on one key", async () => {
    const keys = Array.from(
      { length: 8 },
      (_, index) => `gw_concurrent_key_${String(index)}_0123456789`,
    );
    const results = await Promise.all(keys.map((key) => store(key)));
    expect(results.filter((result) => result === "stored")).toHaveLength(1);
    expect(results.filter((result) => result === "kept")).toHaveLength(7);
    const winner = keys[results.indexOf("stored")];
    await expect(read()).resolves.toBe(winner);
    expect(await readdir(root)).toEqual([GATEWAY_KEY_FILE_NAME]);
  });

  it("fails closed on a missing, linked, widened or malformed key file", async () => {
    await expect(read()).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await store(KEY);
    const path = join(root, GATEWAY_KEY_FILE_NAME);
    await link(path, join(directory, "second-link"));
    await expect(read()).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await rm(join(directory, "second-link"));
    await chmod(path, 0o644);
    await expect(read()).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await rm(path);
    await writeFile(path, "two words\n", { mode: 0o600 });
    await expect(read()).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });

  it("refuses a symbolic link and a root others can read", async () => {
    const elsewhere = join(directory, "elsewhere");
    await writeFile(elsewhere, `${KEY}\n`, { mode: 0o600 });
    await symlink(elsewhere, join(root, GATEWAY_KEY_FILE_NAME));
    await expect(read()).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await expect(store(KEY)).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    expect(await readFile(elsewhere, "utf8")).toBe(`${KEY}\n`);
    await rm(join(root, GATEWAY_KEY_FILE_NAME));
    await chmod(root, 0o755);
    await expect(store(KEY)).rejects.toMatchObject({ code: "storage_failed" });
  });
});

const contractAccounts = Effect.acquireRelease(
  Effect.promise(async () => {
    const accounts = await mkdtemp(join(tmpdir(), "maia-secret-contract-"));
    await Promise.all(
      CONTRACT_CONNECTIONS.map((id) =>
        mkdir(join(accounts, id), { mode: 0o700 }),
      ),
    );
    return accounts;
  }),
  (accounts) =>
    Effect.promise(() => rm(accounts, { force: true, recursive: true })),
);

describeSecretStoreContract(
  "owner-only file",
  contractAccounts.pipe(
    Effect.flatMap(makeGatewayFileSecretStore),
    Effect.provide(platform),
  ),
);

const secrets = () =>
  Effect.runPromise(
    makeGatewayFileSecretStore(directory).pipe(Effect.provide(platform)),
  );

const refusingLinks = Layer.effect(
  FileSystem.FileSystem,
  FileSystem.FileSystem.use((real) =>
    Effect.succeed<FileSystem.FileSystem>({
      ...real,
      link: (_from, to) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            method: "link",
            module: "FileSystem",
            pathOrDescriptor: to,
          }),
        ),
    }),
  ),
);
describe("file secret store", () => {
  it("keeps a GitHub App key beside a gateway key under the same private root", async () => {
    const files = await secrets();
    const appKey = "bnVsbC1rZXktMDEyMzQ1Njc4OQ";
    const put = (reference: SecretRef, value: string) =>
      Effect.runPromise(files.put(reference, Redacted.make(value)));
    const get = (reference: SecretRef) =>
      Effect.runPromise(files.get(reference).pipe(Effect.map(Redacted.value)));

    expect([
      await put(githubKeyRef("connection_gw"), appKey),
      await put(gatewayKeyRef("connection_gw"), KEY),
      await put(githubKeyRef("connection_gw"), KEY),
    ]).toEqual(["stored", "stored", "kept"]);
    expect([
      await get(githubKeyRef("connection_gw")),
      await get(gatewayKeyRef("connection_gw")),
    ]).toEqual([appKey, KEY]);
    const entries = await readdir(root);
    expect(entries.toSorted()).toEqual(["gateway-key", "github-app-key"]);
  });

  it("names the GitHub App key, not a gateway key, when its file is unsafe", async () => {
    const files = await secrets();
    await writeFile(
      join(root, "github-app-key"),
      "bnVsbC1rZXktMDEyMzQ1Njc4OQ",
      {
        mode: 0o644,
      },
    );
    await chmod(join(root, "github-app-key"), 0o644);

    await expect(
      Effect.runPromise(files.get(githubKeyRef("connection_gw"))),
    ).rejects.toThrow("GitHub App private key is missing or unsafe");
  });

  it("refuses a name other than a gateway key or a GitHub App key and an id that leaves the accounts directory", async () => {
    const references: readonly SecretRef[] = [
      { id: "connection_gw", name: "other-key", scope: "connection" },
      { id: "../escape", name: "gateway-key", scope: "connection" },
    ];
    const files = await secrets();
    await Promise.all(
      references.map((reference) =>
        expect(Effect.runPromise(files.get(reference))).rejects.toMatchObject({
          code: "storage_failed",
        }),
      ),
    );
  });

  it("writes through the file system the composition supplies", async () => {
    const error = await Effect.runPromise(
      makeGatewayFileSecretStore(directory).pipe(
        Effect.flatMap((files) =>
          Effect.flip(
            files.put(gatewayKeyRef("connection_gw"), Redacted.make(KEY)),
          ),
        ),
        Effect.provide(Layer.provideMerge(refusingLinks, platform)),
      ),
    );

    expect(error.code).toBe("storage_failed");
    expect(await readdir(root)).toEqual([]);
  });
});

describe("gateway access", () => {
  it("reads the base URL and key of a gateway and nothing for a vendor account", async () => {
    await store(KEY);
    const access = await Effect.runPromise(
      readGatewayAccess(await secrets(), gateway(root)),
    );
    expect(Option.map(access, (found) => found.baseUrl)).toEqual(
      Option.some("https://gateway.example.com"),
    );
    expect(Option.map(access, (found) => Redacted.value(found.key))).toEqual(
      Option.some(KEY),
    );
    expect(String(Option.getOrThrow(access).key)).not.toContain(KEY);
    const vendor: Connection = {
      ...gateway(root),
      executor: "codex-cli",
    };
    const { gateway: _url, ...vendorRecord } = vendor;
    await expect(
      Effect.runPromise(readGatewayAccess(undefined, vendorRecord)),
    ).resolves.toEqual(Option.none());
  });

  it("fails closed for a gateway whose key was never stored, naming the Connection", async () => {
    await expect(
      Effect.runPromise(readGatewayAccess(await secrets(), gateway(root))),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining("'gw'"),
    });
  });

  it("fails closed for a gateway when the Node has no secret store", async () => {
    await expect(
      Effect.runPromise(readGatewayAccess(undefined, gateway(root))),
    ).rejects.toMatchObject({
      code: "command_not_implemented",
      message: expect.stringContaining("'gw'"),
    });
  });
});

const referenced = (path: string, keyEnvironment = "MAIA_GATEWAY_API_KEY") => ({
  ...gateway(path),
  gateway: {
    baseUrl: "https://gateway.example.com",
    keyEnv: keyEnvironment,
  },
});

const readFrom = (
  environment: Record<string, string>,
  keyEnvironment?: string,
  secretStore?: SecretStoreService,
) =>
  Effect.runPromise(
    readGatewayAccess(secretStore, referenced(root, keyEnvironment)).pipe(
      Effect.provide(
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: environment })),
      ),
    ),
  );

describe("gateway access by environment reference", () => {
  it("reads the key from the named variable, without a secret store and without a copy", async () => {
    const access = await readFrom({ ["MAIA_GATEWAY_API_KEY"]: KEY });
    expect(Option.map(access, (found) => found.baseUrl)).toEqual(
      Option.some("https://gateway.example.com"),
    );
    expect(Option.map(access, (found) => Redacted.value(found.key))).toEqual(
      Option.some(KEY),
    );
    expect(String(Option.getOrThrow(access).key)).not.toContain(KEY);
    expect(await readdir(root)).toEqual([]);
  });

  it("reads the variable the Connection names and no other", async () => {
    const environment = {
      ["MAIA_GATEWAY_API_KEY"]: "gw_default_key_0123456789",
      ["MAIA_GATEWAY_API_KEY_TEAM_B"]: KEY,
    };
    const access = await readFrom(environment, "MAIA_GATEWAY_API_KEY_TEAM_B");
    expect(Option.map(access, (found) => Redacted.value(found.key))).toEqual(
      Option.some(KEY),
    );
  });

  it("ignores a key in the secret store when the Connection references a variable", async () => {
    await store("gw_stored_key_0123456789");
    const access = await readFrom(
      { ["MAIA_GATEWAY_API_KEY"]: KEY },
      undefined,
      await secrets(),
    );
    expect(Option.map(access, (found) => Redacted.value(found.key))).toEqual(
      Option.some(KEY),
    );
  });

  it("trims the line break an injected value may carry", async () => {
    const access = await readFrom({ ["MAIA_GATEWAY_API_KEY"]: `${KEY}\n` });
    expect(Option.map(access, (found) => Redacted.value(found.key))).toEqual(
      Option.some(KEY),
    );
  });

  it("fails closed, naming the Connection and the variable but never a value", async () => {
    const environments: readonly Record<string, string>[] = [
      {},
      { ["MAIA_GATEWAY_API_KEY"]: "" },
      { ["MAIA_GATEWAY_API_KEY"]: "short" },
      { ["MAIA_GATEWAY_API_KEY"]: "two words in the value" },
      { ["MAIA_GATEWAY_API_KEY"]: "x".repeat(4097) },
      { ["MAIA_GATEWAY_API_KEY_OTHER"]: KEY },
    ];
    const refusals = await Promise.all(
      environments.map((environment) =>
        Effect.runPromise(
          Effect.flip(
            readGatewayAccess(undefined, referenced(root)).pipe(
              Effect.provide(
                ConfigProvider.layer(
                  ConfigProvider.fromEnv({ env: environment }),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    refusals.forEach((refusal) => {
      expect(refusal.code).toBe("configuration_invalid");
      expect(refusal.message).toContain("'gw'");
      expect(refusal.message).toContain("MAIA_GATEWAY_API_KEY");
      expect(refusal.message).not.toContain(KEY);
      expect(refusal.message).not.toContain("two words");
    });
  });
});
