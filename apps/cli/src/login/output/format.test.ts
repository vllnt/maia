import assert from "node:assert/strict";
import test from "node:test";

import { formatLoginList, isLoginListResult } from "./format.js";

void test("login list names signed-in model providers and the others", () => {
  const result = {
    accounts: [],
    agentProviders: [
      {
        authTypes: ["api_key"],
        id: "vercel-ai-gateway",
        name: "Vercel AI Gateway",
        stored: "api_key",
      },
      { authTypes: ["oauth"], id: "anthropic", name: "Anthropic" },
    ],
    availableProviders: ["anthropic"],
    command: "login.list",
  } as const;
  assert.equal(isLoginListResult(result), true);
  assert.equal(isLoginListResult({ command: "connection.list" }), false);
  assert.equal(
    formatLoginList(result),
    "Worker accounts: none yet.\n" +
      "Maia agent model providers (one credential each)\n" +
      "  Vercel AI Gateway (vercel-ai-gateway)  API key  signed in with API key\n" +
      "Other model providers: anthropic\n",
  );
});
