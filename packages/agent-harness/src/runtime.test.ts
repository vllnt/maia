import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SessionManager } from "@mariozechner/pi-coding-agent";

import { createMaiaAgentSession } from "./runtime.js";

void test("loads explicit Pi extensions and applies their CLI flags", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-agent-extension-"));
  const extensionPath = join(root, "review.mjs");
  await writeFile(
    extensionPath,
    `export default function (pi) {
  pi.registerFlag("plan", { type: "boolean", description: "Plan first" });
  pi.registerCommand("review", {
    description: "Review the current changes",
    handler: async () => {},
  });
  pi.registerTool({
    name: "review_notes",
    label: "Review notes",
    description: "Return review notes",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
  });
}\n`,
    "utf8",
  );
  try {
    const result = await createMaiaAgentSession({
      agentDirectory: join(root, "agent"),
      cwd: root,
      extensionFlagValues: new Map([["plan", true]]),
      extensionPaths: [extensionPath],
      noExtensions: true,
      sessionManager: SessionManager.inMemory(root),
    });
    try {
      const extension = result.extensionsResult.extensions.find(
        ({ path }) => path === extensionPath,
      );
      assert.equal(extension?.commands.has("review"), true);
      assert.equal(extension?.flags.has("plan"), true);
      assert.equal(extension?.tools.has("review_notes"), true);
      assert.equal(
        result.extensionsResult.runtime.flagValues.get("plan"),
        true,
      );
    } finally {
      result.session.dispose();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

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
