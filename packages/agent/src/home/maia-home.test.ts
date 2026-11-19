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

void test("the agent directory is inside the Maia home unless MAIA_AGENT_HOME moves it", () => {
  assert.equal(
    resolveMaiaAgentDirectory(Object.fromEntries([["MAIA_HOME", "/srv/maia"]])),
    join(resolve("/srv/maia"), "agent"),
  );
  assert.equal(
    resolveMaiaAgentDirectory(
      Object.fromEntries([
        ["MAIA_AGENT_HOME", "/srv/agent"],
        ["MAIA_HOME", "/srv/maia"],
      ]),
    ),
    resolve("/srv/agent"),
  );
});
