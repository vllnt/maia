import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

const loginEnvironment = ["HOME", "LOGNAME", "USER"];

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => value instanceof Object && !Array.isArray(value);

/** @param {unknown} value */
const asString = (value) => {
  if (typeof value !== "string") {
    throw new TypeError("expected a string environment name");
  }
  return value;
};

/** @param {unknown} value */
const stringList = (value) => {
  assert.ok(Array.isArray(value));
  return value.map((entry) => asString(entry));
};

const readTurboConfiguration = () => {
  const parsed = /** @type {unknown} */ (
    JSON.parse(readFileSync(join(repositoryRoot, "turbo.json"), "utf8"))
  );
  assert.ok(isRecord(parsed));
  return {
    globalEnv: parsed.globalEnv,
    globalPassThroughEnv: parsed.globalPassThroughEnv,
    tasks: isRecord(parsed.tasks) ? parsed.tasks : {},
  };
};

void test("passes an isolated MAIA_HOME and the Vitest worker count to tasks", () => {
  const configuration = readTurboConfiguration();
  const names = stringList(configuration.globalPassThroughEnv);
  ["MAIA_HOME", "VITEST_MAX_WORKERS"].forEach((name) => {
    assert.ok(
      names.includes(name),
      `${name} must pass through Turbo; strict mode drops it otherwise`,
    );
  });
});

void test("passes exact Darwin PTY login environment through Turbo", () => {
  const configuration = readTurboConfiguration();
  const names = stringList(configuration.globalPassThroughEnv);
  assert.deepEqual(
    loginEnvironment.filter(
      (name) => names.filter((entry) => entry === name).length === 1,
    ),
    loginEnvironment,
  );
  assert.equal(
    names.some((entry) => /[*?]/.test(entry)),
    false,
    "globalPassThroughEnv must not use wildcards",
  );
  const hashed = configuration.globalEnv;
  assert.equal(
    hashed === undefined
      ? false
      : stringList(hashed).some((name) => loginEnvironment.includes(name)),
    false,
    "login identity must not be hashed into the global cache key",
  );
});

void test("every test task, and each package's override of it, hashes the sentinel's planted switch", () => {
  // A package's `#test` task replaces the generic one, its `env` included.
  const { tasks } = readTurboConfiguration();
  const unbound = Object.entries(tasks)
    .filter(([name]) => name === "test" || name.endsWith("#test"))
    .filter(([, task]) => {
      const names = isRecord(task) ? task.env : undefined;
      return !(
        names !== undefined && stringList(names).includes("MAIA_SENTINEL_PLANT")
      );
    })
    .map(([name]) => name);
  assert.deepEqual(unbound, []);
});

void test("the Node package's test task never replays a cached result", () => {
  // The Node test shards restore the Turborepo cache; with no cache for this
  // task, Turbo runs the tests each time.
  const task = readTurboConfiguration().tasks["@maiaos/node#test"];
  assert.ok(isRecord(task));
  assert.equal(task.cache, false);
});
