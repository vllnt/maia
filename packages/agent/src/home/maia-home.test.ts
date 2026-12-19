import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { resolveMaiaAgentDirectory, resolveMaiaAuthPath } from "./maia-home.js";

void test("the auth file is auth.json in the Maia home", () => {
  assert.equal(
    resolveMaiaAuthPath(Object.fromEntries([["MAIA_HOME", "/srv/maia"]])),
    join(resolve("/srv/maia"), "auth.json"),
  );
});

void test("the agent directory derives from the Maia home and no variable moves it", () => {
  assert.equal(
    resolveMaiaAgentDirectory(Object.fromEntries([["MAIA_HOME", "/srv/maia"]])),
    join(resolve("/srv/maia"), "agent"),
  );
  assert.equal(
    resolveMaiaAgentDirectory({}),
    join(homedir(), ".maia", "agent"),
    "the derived path is the default of every earlier release",
  );
  assert.equal(
    resolveMaiaAgentDirectory(
      Object.fromEntries([
        ["MAIA_AGENT_HOME", "/srv/agent"],
        ["MAIA_HOME", "/srv/maia"],
      ]),
    ),
    join(resolve("/srv/maia"), "agent"),
    "the removed MAIA_AGENT_HOME is ignored",
  );
});
