import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { makeProviderPoolStore } from "./pool-store.js";

const nullValue = JSON.parse("null") as null;
const roots: string[] = [];

const validPool = (poolId = "pool_openai_codex") => ({
  credentials: [
    {
      auth: {
        access: "private-access",
        accountId: "private-account",
        expires: 1_900_000_000_000,
        refresh: "private-refresh",
        type: "oauth",
      },
      credentialId: "credential_primary",
    },
  ],
  default: true,
  model: "openai-codex/gpt-5.5",
  poolId,
  providerId: "openai-codex",
  schemaVersion: 1,
});

const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-provider-pools-"));
  roots.push(root);
  const userRoot = join(root, ".maia");
  const pools = join(userRoot, "provider-pools");
  await mkdir(pools, { mode: 0o755, recursive: true });
  const path = join(pools, "pool_openai_codex.json");
  await writeFile(path, JSON.stringify(validPool()), { mode: 0o600 });
  return { path, pools, root, userRoot };
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("provider pool store security", () => {
  it("prepares private directories and reads strict owned pool files", async () => {
    const target = await fixture();
    const pools = await Effect.runPromise(
      makeProviderPoolStore(target.userRoot).list,
    );
    expect(pools).toEqual([
      {
        ...validPool(),
        credentials: validPool().credentials.map((credential) => ({
          ...credential,
          available: true,
        })),
      },
    ]);
    if (process.platform !== "win32") {
      const userRootMetadata = await lstat(target.userRoot);
      const poolsMetadata = await lstat(target.pools);
      expect(userRootMetadata.mode & 0o777).toBe(0o700);
      expect(poolsMetadata.mode & 0o777).toBe(0o700);
    }
  });

  it("reads the provisioned Codex pool format and derives structural availability", async () => {
    const target = await fixture();
    await writeFile(
      target.path,
      JSON.stringify({
        accounts: [
          {
            credential: validPool().credentials[0]?.auth,
            email: nullValue,
            id: "account_primary",
            label: "Primary",
            lastKeepAliveAt: nullValue,
            limits: {
              error: nullValue,
              exhaustedUntil: nullValue,
              primary: nullValue,
              status: "ok",
              updatedAt: 1_900_000_000_000,
              weekly: nullValue,
            },
            nextKeepAliveAt: nullValue,
          },
          {
            credential: validPool().credentials[0]?.auth,
            email: "exhausted@example.invalid",
            id: "account_exhausted",
            label: "Exhausted",
            lastKeepAliveAt: 1_900_000_000_000,
            limits: {
              error: "rate limited",
              exhaustedUntil: 1_900_000_100_000,
              primary: nullValue,
              status: "exhausted",
              updatedAt: 1_900_000_000_000,
              weekly: nullValue,
            },
            nextKeepAliveAt: 1_900_000_200_000,
          },
        ],
        activeAccountId: "account_primary",
        auto: true,
        pinnedAccountId: nullValue,
        version: 1,
      }),
      { mode: 0o600 },
    );

    const [pool] = await Effect.runPromise(
      makeProviderPoolStore(target.userRoot).list,
    );
    expect(pool).toMatchObject({
      default: true,
      model: "openai-codex/gpt-5.5",
      poolId: "openai-codex",
      providerId: "openai-codex",
    });
    expect(
      pool?.credentials.map(({ available, credentialId }) => ({
        available,
        credentialId,
      })),
    ).toEqual([
      { available: true, credentialId: "account_primary" },
      { available: false, credentialId: "account_exhausted" },
    ]);
  });

  it("fails generically without paths or private content for unsafe files", async () => {
    const target = await fixture();
    if (process.platform !== "win32") await chmod(target.path, 0o644);
    const failure = await Effect.runPromise(
      makeProviderPoolStore(target.userRoot).list.pipe(Effect.flip),
    );
    expect(failure).toMatchObject({
      code: "configuration_invalid",
      message: "The Maia provider pool store is unavailable.",
    });
    expect(failure.message).not.toContain(target.root);
    expect(failure.message).not.toContain("private-access");
  });

  it("rejects symlinks and multiply-linked regular files", async () => {
    const target = await fixture();
    const outside = join(target.root, "outside.json");
    await writeFile(outside, JSON.stringify(validPool("pool_linked")), {
      mode: 0o600,
    });
    await symlink(outside, join(target.pools, "pool_linked.json"));
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await rm(join(target.pools, "pool_linked.json"));
    await link(target.path, join(target.pools, "pool_duplicate.json"));
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });

  it("rejects unknown fields, more than 32 credentials, and more than 16 files", async () => {
    const target = await fixture();
    const invalid = validPool();
    await writeFile(target.path, JSON.stringify({ ...invalid, extra: true }), {
      mode: 0o600,
    });
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await writeFile(
      target.path,
      JSON.stringify({
        ...invalid,
        credentials: Array.from({ length: 33 }, (_, index) => ({
          ...invalid.credentials[0],
          credentialId: `credential_${String(index)}`,
        })),
      }),
      { mode: 0o600 },
    );
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    await rm(target.root, { force: true, recursive: true });
    roots.pop();
    const fresh = await fixture();
    await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        writeFile(
          join(fresh.pools, `pool_${String(index)}.json`),
          JSON.stringify({
            ...validPool(`pool_${String(index)}`),
            default: false,
          }),
          { mode: 0o600 },
        ),
      ),
    );
    await expect(
      Effect.runPromise(makeProviderPoolStore(fresh.userRoot).list),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });
});
