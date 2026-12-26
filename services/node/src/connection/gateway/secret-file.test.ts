import { execFileSync } from "node:child_process";
import type * as NodeFs from "node:fs";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  renameSync,
  truncateSync,
} from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  gatewayKeyRef,
  githubKeyRef,
  type SecretRef,
  type SecretStoreService,
  triggerSecretRef,
} from "../../secret-store/index.js";
import {
  CONTRACT_CONNECTIONS,
  describeSecretStoreContract,
} from "../../testing/secret-store-contract.js";
import { withHandleMethods } from "../../testing/update/index.js";

import {
  GATEWAY_KEY_FILE_NAME,
  makeGatewayFileSecretStore,
  readGatewayAccess,
  readGatewayKey,
  storeGatewayKey,
} from "./secret-file.js";

type FileCall = "fstatSync" | "lstatSync";
type Interleaving = {
  armed?: { readonly call: FileCall; readonly change: () => void };
  bytesRead: number;
  fire(call: FileCall): void;
};

/**
 * Runs one armed change right after the read path's `lstatSync` of the key
 * or its `fstatSync`, so a test swaps or grows the file inside the window a
 * real race would hit. It also counts the bytes each read returns.
 */
const interleaving = vi.hoisted(() => {
  const state: Interleaving = {
    bytesRead: 0,
    fire(call) {
      const armed = state.armed;
      if (armed?.call !== call) return;
      state.armed = undefined;
      armed.change();
    },
  };
  return state;
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  return {
    ...actual,
    fstatSync: (...input: Parameters<typeof actual.fstatSync>) => {
      const found = actual.fstatSync(...input);
      interleaving.fire("fstatSync");
      return found;
    },
    lstatSync: (...input: Parameters<typeof actual.lstatSync>) => {
      const found = actual.lstatSync(...input);
      if (String(input[0]).endsWith("gateway-key"))
        interleaving.fire("lstatSync");
      return found;
    },
    readSync: (...input: Parameters<typeof actual.readSync>) => {
      const count = actual.readSync(...input);
      interleaving.bytesRead += count;
      return count;
    },
  };
});

const KEY = "gw_test_key_0123456789";
let directory = "";
let root = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-gateway-key-"));
  root = join(directory, "connection_gw");
  await mkdir(root, { mode: 0o700 });
});

afterEach(async () => {
  interleaving.armed = undefined;
  interleaving.bytesRead = 0;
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

const keyPath = () => join(root, GATEWAY_KEY_FILE_NAME);
const refused = () =>
  expect(read()).rejects.toMatchObject({ code: "configuration_invalid" });
const armAfter = (call: FileCall, change: () => void): void => {
  interleaving.armed = { call, change };
};
const openDescriptors = (): number => readdirSync("/proc/self/fd").length;

describe("fresh key read", () => {
  it("reads a rotated key at once and fails closed as soon as it is revoked", async () => {
    await store(KEY);
    await expect(read()).resolves.toBe(KEY);
    await rm(keyPath());
    await refused();
    await writeFile(keyPath(), "gw_rotated_key_0123456789\n", { mode: 0o600 });
    await expect(read()).resolves.toBe("gw_rotated_key_0123456789");
  });

  it("fails closed when the root is widened or replaced by a link", async () => {
    await store(KEY);
    await chmod(root, 0o750);
    await refused();
    await chmod(root, 0o700);
    await expect(read()).resolves.toBe(KEY);
    await rename(root, `${root}-real`);
    await symlink(`${root}-real`, root);
    await refused();
  });

  it("reads a key at the size bounds and refuses one past them", async () => {
    const longest = "k".repeat(4096);
    await writeFile(keyPath(), `${longest}\n`, { mode: 0o600 });
    await expect(read()).resolves.toBe(longest);
    await rm(keyPath());
    await writeFile(keyPath(), KEY, { mode: 0o600 });
    await expect(read()).resolves.toBe(KEY);
    await rm(keyPath());
    await writeFile(keyPath(), `${longest}k\n`, { mode: 0o600 });
    await refused();
    await rm(keyPath());
    await writeFile(keyPath(), "k".repeat(8 * 1024 + 1), { mode: 0o600 });
    await refused();
    await rm(keyPath());
    await writeFile(
      keyPath(),
      Buffer.concat([
        Buffer.from("gw_"),
        Buffer.from([255, 254]),
        Buffer.from("_key01"),
      ]),
      {
        mode: 0o600,
      },
    );
    await refused();
  });

  it.skipIf(process.platform === "win32")(
    "fails closed on a FIFO in the key's place without opening it",
    async () => {
      execFileSync("mkfifo", ["-m", "600", keyPath()]);
      await refused();
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails closed without blocking when a FIFO replaces the key after its check",
    async () => {
      await store(KEY);
      const fifo = join(root, "swapped-fifo");
      execFileSync("mkfifo", ["-m", "600", fifo]);
      armAfter("lstatSync", () => {
        renameSync(fifo, keyPath());
      });
      await refused();
      expect(interleaving.armed).toBeUndefined();
    },
  );

  it("fails closed when another private file replaces the key after its check", async () => {
    await store(KEY);
    const other = join(root, "swapped-file");
    await writeFile(other, "gw_swapped_key_0123456789\n", { mode: 0o600 });
    armAfter("lstatSync", () => {
      renameSync(other, keyPath());
    });
    await refused();
    expect(interleaving.armed).toBeUndefined();
    await expect(read()).resolves.toBe("gw_swapped_key_0123456789");
  });

  it("fails closed when the opened key grows or shrinks to another valid key before its read", async () => {
    await writeFile(keyPath(), KEY, { mode: 0o600 });
    armAfter("fstatSync", () => {
      appendFileSync(keyPath(), "extra");
    });
    await refused();
    await expect(read()).resolves.toBe(`${KEY}extra`);
    await rm(keyPath());
    await store(KEY);
    armAfter("fstatSync", () => {
      truncateSync(keyPath(), KEY.length);
    });
    await refused();
    await expect(read()).resolves.toBe(KEY);
  });

  it("reads no more than one byte past the bound when the key grows large after its check", async () => {
    await store(KEY);
    armAfter("fstatSync", () => {
      appendFileSync(keyPath(), Buffer.alloc(1024 * 1024, "k"));
    });
    interleaving.bytesRead = 0;
    await refused();
    expect(interleaving.bytesRead).toBe(8 * 1024 + 1);
  });

  it.skipIf(process.platform !== "linux")(
    "closes the key file on every path",
    async () => {
      await store(KEY);
      const before = openDescriptors();
      await expect(read()).resolves.toBe(KEY);
      armAfter("fstatSync", () => {
        appendFileSync(keyPath(), "extra");
      });
      await refused();
      await rm(keyPath());
      await writeFile(keyPath(), "two words\n", { mode: 0o600 });
      await refused();
      expect(openDescriptors()).toBe(before);
    },
  );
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

/**
 * What the store does through the Effect file system, in order: each link,
 * removal and directory sync, and each open with its no-follow option. A
 * sync of `failSync` fails as a disk would.
 */
const fileLog = {
  events: [] as string[],
  failSync: undefined as string | undefined,
  opens: [] as { readonly noFollow: boolean; readonly path: string }[],
  reset() {
    fileLog.events = [];
    fileLog.failSync = undefined;
    fileLog.opens = [];
  },
};

const syncFailure = (path: string) =>
  PlatformError.systemError({
    _tag: "Unknown",
    description: "Input/output error",
    method: "sync",
    module: "FileSystem",
    pathOrDescriptor: path,
  });

/** The real file system, recording into {@link fileLog}. */
const recordingFiles = Layer.effect(
  FileSystem.FileSystem,
  FileSystem.FileSystem.use((real) =>
    Effect.succeed<FileSystem.FileSystem>({
      ...real,
      link: (from, to) =>
        real
          .link(from, to)
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => fileLog.events.push(`link ${to}`)),
            ),
          ),
      open: (path, options) =>
        Effect.sync(() =>
          fileLog.opens.push({ noFollow: options?.noFollow === true, path }),
        ).pipe(
          Effect.andThen(real.open(path, options)),
          Effect.map((file) =>
            withHandleMethods(file, {
              sync: Effect.suspend(() => {
                fileLog.events.push(`sync ${path}`);
                return fileLog.failSync === path
                  ? Effect.fail(syncFailure(path))
                  : file.sync;
              }),
            }),
          ),
        ),
      remove: (path, options) =>
        real
          .remove(path, options)
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => fileLog.events.push(`remove ${path}`)),
            ),
          ),
    }),
  ),
);

const hooked = Layer.provideMerge(recordingFiles, platform);

/** Stores the test's gateway key on the recording file system. */
const storeHookedKey = () =>
  Effect.runPromise(
    storeGatewayKey(root, Redacted.make(KEY)).pipe(Effect.provide(hooked)),
  );

/** The Node's file store on the recording file system. */
const hookedStore = () =>
  Effect.runPromise(
    makeGatewayFileSecretStore(directory, triggers()).pipe(
      Effect.provide(hooked),
    ),
  );

/** Where the trigger tests keep trigger roots, removed with the test's directory. */
const triggers = () => join(directory, "trigger-secrets");

/** The file store a Node builds: Connection keys and trigger signing secrets. */
const withTriggers = () =>
  Effect.runPromise(
    makeGatewayFileSecretStore(directory, triggers()).pipe(
      Effect.provide(platform),
    ),
  );

describe("trigger signing secrets in files", () => {
  const SIGNING = "fake-signing-secret-for-file-store-tests";

  it("keeps each trigger's secret in its own owner-private root, and a retry never replaces it", async () => {
    const files = await withTriggers();
    const put = (id: string, value: string) =>
      Effect.runPromise(files.put(triggerSecretRef(id), Redacted.make(value)));

    expect([
      await put("trigger_a", SIGNING),
      await put("trigger_a", "another-fake-signing-secret-0000000"),
      await put("trigger_b", `${SIGNING}-b`),
    ]).toEqual(["stored", "kept", "stored"]);
    expect(
      Redacted.value(
        await Effect.runPromise(files.get(triggerSecretRef("trigger_a"))),
      ),
    ).toBe(SIGNING);
    const root = join(triggers(), "trigger_a");
    const modes = await Promise.all([
      stat(root),
      stat(join(root, "signing-secret")),
    ]);
    expect(modes.map(({ mode }) => (mode & 0o777).toString(8))).toEqual([
      "700",
      "600",
    ]);
    expect(await readdir(root)).toEqual(["signing-secret"]);
  });

  it("fails closed on a trigger root others can read, naming the trigger's secret", async () => {
    const files = await withTriggers();
    await mkdir(triggers(), { mode: 0o700 });
    await mkdir(join(triggers(), "trigger_open"));
    await chmod(join(triggers(), "trigger_open"), 0o755);

    const put = await Effect.runPromise(
      Effect.flip(
        files.put(triggerSecretRef("trigger_open"), Redacted.make(SIGNING)),
      ),
    );
    const get = await Effect.runPromise(
      Effect.flip(files.get(triggerSecretRef("trigger_open"))),
    );

    expect(put).toMatchObject({ code: "storage_failed" });
    expect(get).toMatchObject({ code: "configuration_invalid" });
    expect(get.message).toContain(
      "trigger signing secret is missing or unsafe, so this trigger fails closed",
    );
    expect(await readdir(join(triggers(), "trigger_open"))).toEqual([]);
  });

  it("refuses a trigger id that leaves its directory, another name, and any trigger on a store without triggers", async () => {
    const files = await withTriggers();
    const connectionsOnly = await secrets();
    const refused = [
      files.put(
        { id: "../escape", name: "signing-secret", scope: "trigger" },
        Redacted.make(SIGNING),
      ),
      files.put(
        { id: "trigger_a", name: "gateway-key", scope: "trigger" },
        Redacted.make(SIGNING),
      ),
      files.put(
        { id: "trigger_a", name: "signing-secret", scope: "connection" },
        Redacted.make(SIGNING),
      ),
      connectionsOnly.put(
        triggerSecretRef("trigger_a"),
        Redacted.make(SIGNING),
      ),
    ];

    const errors = await Promise.all(
      refused.map((attempt) => Effect.runPromise(Effect.flip(attempt))),
    );

    expect(errors.map(({ code }) => code)).toEqual([
      "storage_failed",
      "storage_failed",
      "storage_failed",
      "storage_failed",
    ]);
    expect(errors.map(({ message }) => message).join("\n")).not.toContain(
      SIGNING,
    );
    expect(existsSync(triggers())).toBe(false);
    expect(await readdir(directory)).toEqual(["connection_gw"]);
  });

  /** A trigger's secret placed by hand under `parent`, as a store would leave it. */
  const placeSecret = async (parent: string, id: string) => {
    await mkdir(join(parent, id), { mode: 0o700 });
    await writeFile(join(parent, id, "signing-secret"), `${SIGNING}\n`, {
      mode: 0o600,
    });
  };

  /** An attempt's error code, "served" when it succeeded, or "leaked" when its message holds the secret. */
  const outcome = (
    attempt: Effect.Effect<unknown, { code: string; message: string }>,
  ) =>
    Effect.runPromise(
      Effect.match(attempt, {
        onFailure: ({ code, message }) =>
          message.includes(SIGNING) ? "leaked" : code,
        onSuccess: () => "served",
      }),
    );

  /** What a put of a new trigger and a get of a placed one answer. */
  const putAndGet = async (files: SecretStoreService) => ({
    get: await outcome(files.get(triggerSecretRef("trigger_a"))),
    put: await outcome(
      files.put(triggerSecretRef("trigger_b"), Redacted.make(SIGNING)),
    ),
  });

  it("refuses a trigger-secrets directory that is a link out of the profile, on put and get", async () => {
    const outside = join(directory, "outside");
    await mkdir(outside, { mode: 0o700 });
    await placeSecret(outside, "trigger_a");
    await symlink(outside, triggers());

    expect(await putAndGet(await withTriggers())).toEqual({
      get: "configuration_invalid",
      put: "storage_failed",
    });
    expect(await readdir(outside)).toEqual(["trigger_a"]);
  });

  it("refuses a trigger-secrets directory others can read, on put and get", async () => {
    await mkdir(triggers(), { mode: 0o700 });
    await placeSecret(triggers(), "trigger_a");
    await chmod(triggers(), 0o755);

    expect(await putAndGet(await withTriggers())).toEqual({
      get: "configuration_invalid",
      put: "storage_failed",
    });
    expect(await readdir(triggers())).toEqual(["trigger_a"]);
  });

  it.each([
    ["the state directory", () => directory],
    ["trigger-secrets", triggers],
  ])(
    "fails every put while %s cannot sync, then a put once it can stores the secret",
    async (_parent, parent) => {
      fileLog.reset();
      fileLog.failSync = parent();
      const files = await hookedStore();
      const put = () =>
        outcome(
          files.put(triggerSecretRef("trigger_a"), Redacted.make(SIGNING)),
        );

      expect([await put(), await put()]).toEqual([
        "storage_failed",
        "storage_failed",
      ]);
      expect(
        fileLog.events.filter((event) => event === `sync ${parent()}`),
      ).toHaveLength(2);
      fileLog.failSync = undefined;
      expect(await put()).toBe("served");
      expect(await outcome(files.get(triggerSecretRef("trigger_a")))).toBe(
        "served",
      );
    },
  );

  it.each([
    ["the first trigger", []],
    ["a later trigger", ["trigger_a"]],
  ])(
    "syncs both parents for %s, and its root after the link and the temporary's removal",
    async (_case, earlier: string[]) => {
      const files = await hookedStore();
      const put = (id: string) =>
        Effect.runPromise(
          files.put(triggerSecretRef(id), Redacted.make(SIGNING)),
        );
      await Promise.all(earlier.map(put));
      fileLog.reset();
      await put("trigger_b");
      const { events } = fileLog;
      const rootSync = events.indexOf(`sync ${join(triggers(), "trigger_b")}`);
      const linked = events.indexOf(
        `link ${join(triggers(), "trigger_b", "signing-secret")}`,
      );
      const removed = events.findIndex((event) =>
        /^remove .*\.tmp$/u.test(event),
      );

      expect(events.filter((event) => event.startsWith("sync "))).toEqual([
        `sync ${directory}`,
        `sync ${triggers()}`,
        `sync ${join(triggers(), "trigger_b")}`,
      ]);
      expect([linked >= 0, removed >= 0]).toEqual([true, true]);
      expect(Math.max(linked, removed)).toBeLessThan(rootSync);
    },
  );

  it("opens each directory it syncs without following a link, for a gateway key and a trigger, first time and retry", async () => {
    fileLog.reset();
    const files = await hookedStore();
    const putTrigger = () =>
      Effect.runPromise(
        files.put(triggerSecretRef("trigger_a"), Redacted.make(SIGNING)),
      );

    expect([
      await storeHookedKey(),
      await storeHookedKey(),
      await putTrigger(),
      await putTrigger(),
    ]).toEqual(["stored", "kept", "stored", "kept"]);
    expect(fileLog.opens.filter((open) => !open.noFollow)).toEqual([]);
    expect(fileLog.opens.length).toBeGreaterThanOrEqual(8);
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
