import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "@maiaos/sdk";

import * as view from "./index.js";

void test("re-exports the SDK's Session attach reducer without a fork", () => {
  assert.equal(view.reduceSessionAttach, sdk.reduceSessionAttach);
  assert.equal(view.initialSessionAttachView, sdk.initialSessionAttachView);
  assert.equal(view.sessionAttachCursor, sdk.sessionAttachCursor);
  assert.equal(view.isNewSessionRecord, sdk.isNewSessionRecord);
  assert.equal(view.sessionItemText, sdk.sessionItemText);
  assert.equal(view.MAX_SESSION_VIEW_TURNS, sdk.MAX_SESSION_VIEW_TURNS);
});
