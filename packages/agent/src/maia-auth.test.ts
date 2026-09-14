import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  parseMaiaAuthFile,
  VERCEL_AI_GATEWAY_PROVIDER,
  writeMaiaApiKeyCredential,
} from "./maia-auth.js";

void test("stores a Vercel AI Gateway key in Maia auth.json", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-auth-"));
  try {
    const authPath = await writeMaiaApiKeyCredential({
      environment: { ["MAIA_HOME"]: root },
      key: " vck_test_key \n",
      providerId: VERCEL_AI_GATEWAY_PROVIDER,
    });
    const stored = JSON.parse(await readFile(authPath, "utf8")) as {
      readonly ["vercel-ai-gateway"]: {
        readonly key: string;
        readonly type: string;
      };
    };
    assert.equal(authPath, join(root, "auth.json"));
    assert.equal(stored["vercel-ai-gateway"]?.type, "api_key");
    assert.equal(stored["vercel-ai-gateway"]?.key, "vck_test_key");
    const parsed = parseMaiaAuthFile(await readFile(authPath, "utf8"));
    assert.equal(parsed[VERCEL_AI_GATEWAY_PROVIDER]?.type, "api_key");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
