import assert from "node:assert/strict";
import test from "node:test";

import { SESSION_DEFAULT_STALE_ERROR_CODE } from "@maiaos/sdk";

import { REMEMBERED, runInRepository } from "../testing/defaults.js";

import { defaultsHint } from "./defaults.js";

void test("session defaults show reads the default of the folder's Project", async () => {
  const shown = await runInRepository(["session", "defaults", "show"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout).result, {
    command: "session.defaults.show",
    result: REMEMBERED,
  });
  assert.match(
    JSON.stringify(shown.seen.at(-1)),
    /"session\.defaults\.show".*"workspaceId":"workspace_app"/u,
  );
});

void test("session defaults show outside a registered Project names 'maia project register .'", async () => {
  const outside = await runInRepository(["session", "defaults", "show"], {
    registered: false,
  });
  assert.equal(outside.code, 64);
  assert.match(outside.stderr, /maia project register \./u);
});

void test("only a stale default gets the hint that names the options picking another account", () => {
  assert.match(
    defaultsHint({
      code: SESSION_DEFAULT_STALE_ERROR_CODE,
      message: "Stale.",
      retryable: false,
    }) ?? "",
    /--harness.*--connection/u,
  );
  assert.equal(
    defaultsHint({
      code: "resource_not_found",
      message: "Gone.",
      retryable: false,
    }),
    undefined,
  );
});
