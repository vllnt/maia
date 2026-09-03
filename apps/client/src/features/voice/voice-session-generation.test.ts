import assert from "node:assert/strict";
import test from "node:test";

import {
  guardVoiceSessionCallback,
  isCurrentVoiceSessionGeneration,
  type VoiceSessionGeneration,
} from "./voice-session-generation.ts";

const initial: VoiceSessionGeneration = {
  realtime: 1,
  scopeKey: "workspace-scope-a",
};

void test("voice generation equality binds callbacks to scope and realtime mount", () => {
  assert.equal(isCurrentVoiceSessionGeneration(initial, initial), true);
  assert.equal(
    isCurrentVoiceSessionGeneration(
      { ...initial, scopeKey: "workspace-scope-b" },
      initial,
    ),
    false,
  );
  assert.equal(
    isCurrentVoiceSessionGeneration({ ...initial, realtime: 2 }, initial),
    false,
  );
  assert.equal(isCurrentVoiceSessionGeneration(undefined, initial), false);
});

void test("generation guard drops stale scope, realtime, and unmounted callbacks", () => {
  let current: undefined | VoiceSessionGeneration = initial;
  const received: string[] = [];
  const guarded = guardVoiceSessionCallback(
    () => current,
    initial,
    (value: string) => received.push(value),
  );

  guarded("current");
  current = { realtime: 1, scopeKey: "workspace-scope-b" };
  guarded("replaced-scope");
  current = { realtime: 2, scopeKey: "workspace-scope-a" };
  guarded("replaced-realtime");
  current = undefined;
  guarded("unmounted");

  assert.deepEqual(received, ["current"]);
});
