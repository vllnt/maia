import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  resolveMaiaAgentDirectory,
  resolveMaiaAuthPath,
  resolveMaiaConfigPath,
  resolveMaiaHome,
} from "./maia-home.js";

void test("the Maia home is MAIA_HOME, else ~/.maia, and holds the files", () => {
  const environment = Object.fromEntries([["MAIA_HOME", "/srv/maia"]]);
  assert.equal(resolveMaiaHome(environment), resolve("/srv/maia"));
  assert.equal(resolveMaiaHome({}), join(homedir(), ".maia"));
  assert.equal(
    resolveMaiaConfigPath(environment),
    join(resolve("/srv/maia"), "config.toml"),
  );
  assert.equal(
    resolveMaiaAuthPath(environment),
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
