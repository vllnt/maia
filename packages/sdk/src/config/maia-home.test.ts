import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  resolveMaiaConfigPath,
  resolveMaiaHome,
  resolveProfileConfigPath,
} from "./maia-home.js";

void test("the Maia home is MAIA_HOME, else ~/.maia, and holds the config files", () => {
  const environment = Object.fromEntries([["MAIA_HOME", "/srv/maia"]]);
  assert.equal(resolveMaiaHome(environment), resolve("/srv/maia"));
  assert.equal(resolveMaiaHome({}), join(homedir(), ".maia"));
  assert.equal(
    resolveMaiaConfigPath(environment),
    join(resolve("/srv/maia"), "config.toml"),
  );
  assert.equal(
    resolveProfileConfigPath(environment, "work"),
    join(resolve("/srv/maia"), "profiles", "work", "config.toml"),
  );
});
