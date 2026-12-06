import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { sectionDirectives } from "./unit-directives.mjs";

const DOORBELL = "%h/.local/state/maia/profiles/default/update-requested";

/**
 * @param {string} name
 * @returns {Promise<string>}
 */
const read = (name) =>
  readFile(fileURLToPath(new URL(name, import.meta.url)), "utf8");

const pathUnit = await read("maia-update.path");
const watched = sectionDirectives(pathUnit, "[Path]");
const installed = sectionDirectives(pathUnit, "[Install]");
const service = sectionDirectives(
  await read("maia-update.service"),
  "[Service]",
);

void test("starts the updater's service as soon as the doorbell file exists", () => {
  assert.deepEqual(watched.get("PathExists"), [DOORBELL]);
  assert.deepEqual(watched.get("Unit"), ["maia-update.service"]);
});

void test("never watches the state file, which every run rewrites", () => {
  assert.deepEqual([...watched.keys()].toSorted(), ["PathExists", "Unit"]);
  assert.equal(
    [...watched.values()].flat().some((value) => value.includes("state.json")),
    false,
  );
});

void test("the service removes the doorbell as it starts, so one request starts one run", () => {
  assert.deepEqual(service.get("ExecStartPre"), [
    `-/usr/bin/rm -f ${DOORBELL}`,
  ]);
});

void test("the service updates the profile whose doorbell the path unit watches", () => {
  const [command] = service.get("ExecStart") ?? [];
  assert.ok(command?.endsWith(" --profile default"), command);
});

void test("is wanted by the paths target", () => {
  assert.deepEqual(installed.get("WantedBy"), ["paths.target"]);
});
