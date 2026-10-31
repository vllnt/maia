// Cases from an earlier private harness configuration extensions/pi-session-title/pi-session-title.test.mjs
// at commit b90808fbd2e51301ab8351367c69c5166c44ead7 (D-069), plus the
// heuristic fallback that Maia keeps.
import assert from "node:assert/strict";
import test from "node:test";

import { heuristicTitle, sanitizeTitle } from "./title.js";

void test("sanitizes a title into two to six Title Case words", () => {
  assert.equal(
    sanitizeTitle("Title: FixOAuthCallbackRace"),
    "Fix OAuth Callback Race",
  );
  assert.equal(sanitizeTitle("Help"), "");
  assert.equal(
    sanitizeTitle("please update the api docs"),
    "Update the API Docs",
  );
  assert.equal(
    sanitizeTitle("move every json rpc handler into the session store today"),
    "Move Every JSON RPC Handler Into",
  );
});

void test("titles a request from its first sentence and skips acknowledgements", () => {
  assert.equal(
    heuristicTitle("Fix the OAuth callback race. Then run the tests."),
    "Fix the OAuth Callback Race",
  );
  assert.equal(
    heuristicTitle("/goal ship the dashboard without regressions"),
    "Ship the Dashboard Without Regressions",
  );
  assert.equal(
    heuristicTitle("Hey, refactor the session store"),
    "Refactor the Session Store",
  );
  assert.equal(heuristicTitle("thanks!"), "");
  assert.equal(
    heuristicTitle(
      '<skill name="review" location="/Users/someone/.maia/skills/review/SKILL.md">Review the diff</skill>',
    ),
    "",
  );
  assert.equal(heuristicTitle("ok"), "");
});
