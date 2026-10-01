import assert from "node:assert/strict";
import test from "node:test";

import {
  effectiveLoginOptions,
  hasLocalBrowser,
  headlessLoginHint,
} from "./login.js";

/** One environment variable, named as the operating system names it. */
const environment = (name: string, value: string): NodeJS.ProcessEnv =>
  Object.fromEntries([[name, value]]);

void test("a browser is local only outside SSH and, on Linux, with a display", () => {
  assert.equal(hasLocalBrowser({}, "darwin"), true);
  assert.equal(
    hasLocalBrowser(
      environment("SSH_CONNECTION", "1.2.3.4 5 6.7.8.9 22"),
      "darwin",
    ),
    false,
  );
  assert.equal(
    hasLocalBrowser(environment("SSH_TTY", "/dev/pts/0"), "linux"),
    false,
  );
  assert.equal(hasLocalBrowser({}, "linux"), false);
  assert.equal(hasLocalBrowser(environment("DISPLAY", ":0"), "linux"), true);
  assert.equal(
    hasLocalBrowser(environment("WAYLAND_DISPLAY", "wayland-0"), "freebsd"),
    true,
  );
  assert.equal(hasLocalBrowser({}, "win32"), true);
});

void test("headless sign-in switches Codex to its device code and explains Claude's paste-back", () => {
  assert.deepEqual(effectiveLoginOptions({ deviceCode: false }, false), {
    deviceCode: true,
  });
  assert.deepEqual(effectiveLoginOptions({ deviceCode: false }, true), {
    deviceCode: false,
  });
  assert.deepEqual(effectiveLoginOptions({ deviceCode: true }, true), {
    deviceCode: true,
  });
  assert.match(headlessLoginHint("claude-code"), /paste the code/u);
  assert.match(headlessLoginHint("codex-cli"), /enter the code/u);
});
