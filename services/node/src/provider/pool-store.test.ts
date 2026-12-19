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
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CurrentAgentSettings } from "../settings/index.js";

import {
  configuredProviderPoolStore,
  defaultProviderPoolUserRoot,
  makeProviderPoolStore,
} from "./pool-store.js";

const roots: string[] = [];

const oauth = {
  access: "private-access",
  accountId: "private-account",
  expires: 1_900_000_000_000,
  refresh: "private-refresh",
  type: "oauth" as const,
};

const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-provider-auth-"));
  roots.push(root);
  const userRoot = join(root, ".maia");
  await mkdir(userRoot, { mode: 0o700, recursive: true });
  const path = join(userRoot, "auth.json");
  await writeFile(
    path,
    `${JSON.stringify(
      Object.fromEntries([
        ["openai-codex", oauth],
        ["vercel-ai-gateway", { key: "vck_test", type: "api_key" }],
      ]),
    )}\n`,
    { mode: 0o600 },
  );
  return { path, root, userRoot };
};

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("provider pool store from Maia auth.json", () => {
  it("reads the auth file from MAIA_HOME, where maia login writes it", () => {
    expect(
      defaultProviderPoolUserRoot(
        Object.fromEntries([["MAIA_HOME", "/srv/maia-home"]]),
      ),
    ).toBe("/srv/maia-home");
    expect(defaultProviderPoolUserRoot({})).toBe(join(homedir(), ".maia"));
  });

  it("projects OAuth providers and ignores API keys", async () => {
    const target = await fixture();
    const pools = await Effect.runPromise(
      makeProviderPoolStore(target.userRoot, "openai-codex/gpt-5.6-luna").list,
    );
    expect(pools).toEqual([
      {
        credentials: [
          {
            auth: oauth,
            available: true,
            credentialId: "credential_openai-codex",
          },
        ],
        default: true,
        model: "openai-codex/gpt-5.6-luna",
        poolId: "openai-codex",
        providerId: "openai-codex",
        schemaVersion: 1,
      },
    ]);
    if (process.platform !== "win32") {
      const userRootMetadata = await lstat(target.userRoot);
      expect(userRootMetadata.mode & 0o777).toBe(0o700);
    }
  });

  it("returns no pools when auth.json is absent", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-provider-auth-missing-"));
    roots.push(root);
    const userRoot = join(root, ".maia");
    await mkdir(userRoot, { mode: 0o700, recursive: true });
    await expect(
      Effect.runPromise(makeProviderPoolStore(userRoot).list),
    ).resolves.toEqual([]);
  });

  it("ignores leftover provider-pools files", async () => {
    const target = await fixture();
    const leftover = join(target.userRoot, "provider-pools");
    await mkdir(leftover, { mode: 0o700 });
    await writeFile(
      join(leftover, "openai-codex.json"),
      JSON.stringify({
        credentials: [
          {
            auth: { ...oauth, access: "leftover-access" },
            credentialId: "credential_leftover",
          },
        ],
        default: true,
        model: "openai-codex/gpt-5.5",
        poolId: "openai-codex",
        providerId: "openai-codex",
        schemaVersion: 1,
      }),
      { mode: 0o600 },
    );
    const [pool] = await Effect.runPromise(
      makeProviderPoolStore(target.userRoot).list,
    );
    expect(pool?.credentials[0]?.auth.access).toBe("private-access");
    expect(pool?.model).toBe("openai-codex");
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

  it("takes agent.model from the start and never reads config.toml itself", async () => {
    const target = await fixture();
    await writeFile(
      join(target.userRoot, "config.toml"),
      "[agent]\nmodel = 5\n",
      {
        mode: 0o644,
      },
    );
    const pools = await Effect.runPromise(
      makeProviderPoolStore(target.userRoot, "openai-codex/gpt-5.6-luna").list,
    );
    expect(pools.map(({ model }) => model)).toEqual([
      "openai-codex/gpt-5.6-luna",
    ]);
  });

  it("the configured store takes agent.model from the profile's settings", async () => {
    const target = await fixture();
    vi.stubEnv("MAIA_HOME", target.userRoot);
    const pools = await Effect.runPromise(
      Effect.flatMap(configuredProviderPoolStore, (store) => store.list).pipe(
        Effect.provideService(CurrentAgentSettings, {
          model: "openai-codex/gpt-5.6-luna",
        }),
      ),
    );
    expect(pools.map(({ model }) => model)).toEqual([
      "openai-codex/gpt-5.6-luna",
    ]);
  });

  it("rejects symlinks and multiply-linked regular files", async () => {
    const target = await fixture();
    const outside = join(target.root, "outside.json");
    await writeFile(
      outside,
      JSON.stringify(Object.fromEntries([["openai-codex", oauth]])),
      { mode: 0o600 },
    );
    await rm(target.path);
    await symlink(outside, target.path);
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    await rm(target.path);
    await writeFile(
      target.path,
      `${JSON.stringify(Object.fromEntries([["openai-codex", oauth]]))}\n`,
      { mode: 0o600 },
    );
    const linked = join(target.userRoot, "auth.link.json");
    await link(target.path, linked);
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
    });
  });

  it("rejects unknown credential types and more than 16 subscription pools", async () => {
    const target = await fixture();
    await writeFile(
      target.path,
      JSON.stringify(
        Object.fromEntries([
          ["openai-codex", { ...oauth, extra: true, type: "other" }],
        ]),
      ),
      { mode: 0o600 },
    );
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({
      code: "configuration_invalid",
    });
    const providers = Object.fromEntries(
      Array.from({ length: 17 }, (_, index) => [
        `provider${String(index)}`,
        oauth,
      ]),
    );
    await writeFile(target.path, JSON.stringify(providers), { mode: 0o600 });
    await expect(
      Effect.runPromise(makeProviderPoolStore(target.userRoot).list),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("projects an access-only subscription beside many API-key providers", async () => {
    const target = await fixture();
    const keys = Array.from({ length: 40 }, (_, index) => [
      `provider${String(index)}`,
      { key: "key", type: "api_key" },
    ]);
    const openrouter = {
      access: "private-access",
      expires: Number.MAX_SAFE_INTEGER,
      refresh: "",
      type: "oauth",
    };
    await writeFile(
      target.path,
      JSON.stringify(Object.fromEntries([...keys, ["openrouter", openrouter]])),
      { mode: 0o600 },
    );
    const pools = await Effect.runPromise(
      makeProviderPoolStore(target.userRoot).list,
    );
    expect(pools.map((pool) => pool.providerId)).toEqual(["openrouter"]);
    expect(pools[0]?.credentials[0]?.auth.refresh).toBe("");
  });
});
