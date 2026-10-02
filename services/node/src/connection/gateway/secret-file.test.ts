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

import type { Connection } from "@maiaos/protocol";
import { Effect, Option, Redacted } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  GATEWAY_KEY_FILE_NAME,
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

const store = (key: string) =>
  Effect.runPromise(storeGatewayKey(root, Redacted.make(key)));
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

describe("gateway access", () => {
  it("reads the base URL and key of a gateway and nothing for a vendor account", async () => {
    await store(KEY);
    const access = await Effect.runPromise(readGatewayAccess(gateway(root)));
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
      Effect.runPromise(readGatewayAccess(vendorRecord)),
    ).resolves.toEqual(Option.none());
  });

  it("fails closed for a gateway whose key was never stored", async () => {
    await expect(
      Effect.runPromise(readGatewayAccess(gateway(root))),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });
});
