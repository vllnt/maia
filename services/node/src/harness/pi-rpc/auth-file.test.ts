import { chmod, lstat, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { writePiRpcAuthFile } from "./auth-file.js";

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

describe("node-private Pi RPC auth file", () => {
  it("writes oauth credentials only under the Maia agent directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-auth-"));
    roots.add(root);
    const agentDirectory = join(root, "agent");
    await mkdir(agentDirectory, { mode: 0o700 });
    await chmod(agentDirectory, 0o700);
    await Effect.runPromise(
      writePiRpcAuthFile(agentDirectory, "openai-codex", {
        access: "test-access",
        accountId: "test-account",
        expires: 1_700_000_000_000,
        refresh: "test-refresh",
        type: "oauth",
      }),
    );
    const authPath = join(agentDirectory, "auth.json");
    const metadata = await lstat(authPath);
    const payload = JSON.parse(await readFile(authPath, "utf8")) as {
      readonly ["openai-codex"]: { readonly type: string };
    };
    expect((metadata.mode & 0o777) === 0o600).toBe(true);
    expect(authPath.includes(join(".pi", "agent"))).toBe(false);
    expect(payload["openai-codex"]?.type).toBe("oauth");
  });
});
