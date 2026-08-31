import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SessionManager } from "@mariozechner/pi-coding-agent";

import { createMaiaAgentSession } from "./runtime.js";

void test("keeps a delivered provider credential in memory only", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-auth-"));
  const agentDirectory = join(root, "agent");
  const authPath = join(agentDirectory, "auth.json");
  const credential = {
    auth: {
      access: "private-access",
      accountId: "private-account",
      expires: Date.now() + 60 * 60 * 1000,
      refresh: "private-refresh",
      type: "oauth" as const,
    },
    providerId: "openai-codex",
  };
  try {
    const result = await createMaiaAgentSession({
      agentDirectory,
      cwd: root,
      durableSessionId: "session-private-auth",
      model: "openai-codex/gpt-5.5",
      providerCredential: credential,
      sessionManager: SessionManager.inMemory(root),
    });
    try {
      assert.equal(existsSync(authPath), false);
      assert.deepEqual(
        result.services.authStorage.get("openai-codex"),
        credential.auth,
      );
    } finally {
      result.session.dispose();
    }
    assert.equal(existsSync(authPath), false);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
