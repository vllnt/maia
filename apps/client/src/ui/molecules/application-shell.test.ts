import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

void test("the application shell has no permanent prototype disclosure banner", async () => {
  const source = await readFile(
    new URL("application-shell.tsx", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(source, /UI prototype/u);
  assert.doesNotMatch(source, /DisclosureBar|MaiaApplicationDisclosure/u);
  assert.doesNotMatch(source, /synthetic, inert fixture/u);
  assert.match(source, /name: "MaiaApplicationShell"/u);
  assert.match(source, /role="main"/u);
});
