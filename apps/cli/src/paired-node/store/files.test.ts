import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { pathsOf, requireName } from "./files.js";

const refusedName = (name: string) =>
  Effect.runPromise(Effect.flip(requireName(name)));

void test("a paired Node keeps a credential and a record named after it", () => {
  const directory = join("nodes", "profile");
  assert.deepEqual(pathsOf(directory, "studio"), {
    credential: join(directory, "studio.credential"),
    record: join(directory, "studio.json"),
  });
});

void test("a name is lowercase letters, digits and dashes, and not local", async () => {
  await Effect.runPromise(requireName("studio-2"));
  const refusal = await refusedName("local");
  assert.ok(refusal instanceof MaiaClientError);
  assert.equal(refusal.code, "invalid_request");
  assert.equal(
    refusal.message,
    "'local' cannot name a Node: use lowercase letters, digits and '-', and not 'local'.",
  );
  const others = await Promise.all(
    ["Studio", "-studio", "two words"].map(refusedName),
  );
  assert.deepEqual(
    others.map(({ code }) => code),
    ["invalid_request", "invalid_request", "invalid_request"],
  );
});
