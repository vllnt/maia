import { hostname, userInfo } from "node:os";

import { describe, expect, it } from "vitest";

import { NEUTRAL_HOSTNAME } from "./harness-fixture-scan.mjs";
import { cleanEnvironment } from "./record-harness-fixtures.mjs";

/** Every variable a recording gets: nothing else of the calling shell reaches it. */
const ALLOWED = [
  "HOME",
  "HOSTNAME",
  "LOGNAME",
  "MAIA_RECORD_FIXTURES",
  "MAIA_RECORD_HOME",
  "MAIA_RECORD_HOSTNAME",
  "MAIA_RECORD_USER",
  "PATH",
  "TMPDIR",
  "USER",
  "USERPROFILE",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_STATE_HOME",
];

describe("harness fixture recording environment", () => {
  const environment = cleanEnvironment("/tmp/maia-record-test", [
    "test-echo",
    "other-executor",
  ]);

  it("runs under the temporary home and the neutral names", () => {
    expect(environment.HOME).toBe("/tmp/maia-record-test");
    expect(environment.HOSTNAME).toBe(NEUTRAL_HOSTNAME);
    expect(environment.USER).toBe("maia");
    expect(environment.XDG_STATE_HOME).toBe(
      "/tmp/maia-record-test/.local/state",
    );
  });

  it("hands the real names to the recorder to redact and scan for", () => {
    expect(environment.MAIA_RECORD_HOSTNAME).toBe(hostname());
    expect(environment.MAIA_RECORD_USER).toBe(userInfo().username);
    expect(environment.MAIA_RECORD_FIXTURES).toBe("test-echo,other-executor");
  });

  it("holds no login, token or other variable of the calling shell", () => {
    expect(Object.keys(environment).toSorted()).toEqual(ALLOWED);
  });
});
