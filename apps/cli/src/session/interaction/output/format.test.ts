import assert from "node:assert/strict";
import test from "node:test";

import type { InteractionListResult } from "@maiaos/sdk";

import { formatInteractionResult, isInteractionResult } from "./format.js";

void test("interaction text states that answers authorize nothing and stays one JSON line", () => {
  const result: InteractionListResult = {
    items: [],
    method: "interaction.list",
    projectId: "project_01",
    sessionId: "session_01",
  };
  const output = { command: result.method, result };
  assert.equal(isInteractionResult(output), true);
  assert.equal(isInteractionResult({ command: "hold.list" }), false);
  assert.equal(
    formatInteractionResult(output),
    `Recorded only; does not authorize any operation.\n${JSON.stringify(result)}\n`,
  );
});
