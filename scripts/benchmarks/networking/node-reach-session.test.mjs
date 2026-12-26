import assert from "node:assert/strict";
import { test } from "node:test";

import { HOST_AUTHORITY, LOAD_LIMIT_OFF } from "../harness/measure-node.mjs";

import { storySettings } from "./node-reach-session.mjs";

void test("a setting the Session Node needed is reported with the story's, so the run is not counted as proven on a default Node", () => {
  assert.deepEqual(storySettings([], { settings: [HOST_AUTHORITY] }), [
    HOST_AUTHORITY,
  ]);
  assert.deepEqual(
    storySettings([LOAD_LIMIT_OFF], {
      settings: [LOAD_LIMIT_OFF, HOST_AUTHORITY],
    }),
    [LOAD_LIMIT_OFF, HOST_AUTHORITY],
  );
});

void test("two default Nodes leave the story on a default Node", () => {
  assert.deepEqual(storySettings([], { settings: [] }), []);
});
