import assert from "node:assert/strict";
import test from "node:test";

import {
  type DesktopMicrophoneInvoke,
  makeDesktopMicrophonePermission,
} from "./desktop-microphone-permission.ts";

const answering =
  (state: unknown, commands: string[]): DesktopMicrophoneInvoke =>
  <T>(command: string) => {
    commands.push(command);
    return Promise.resolve({ state } as T);
  };

void test("browsers need no Desktop microphone grant and send no native command", async () => {
  const commands: string[] = [];
  const request = makeDesktopMicrophonePermission(
    answering("denied", commands),
    () => false,
  );
  assert.equal(await request(), "not_required");
  assert.deepEqual(commands, []);
});

void test("the Desktop host grant maps to a closed permission vocabulary", async () => {
  const cases: readonly (readonly [unknown, string])[] = [
    ["authorized", "authorized"],
    ["denied", "denied"],
    ["restricted", "unavailable"],
    [undefined, "unavailable"],
  ];
  await Promise.all(
    cases.map(async ([state, expected]) => {
      const commands: string[] = [];
      const request = makeDesktopMicrophonePermission(
        answering(state, commands),
        () => true,
      );
      assert.equal(await request(), expected);
      assert.deepEqual(commands, ["microphone_permission"]);
    }),
  );
});

void test("a native permission failure reaches the capture adapter", async () => {
  const failure = new Error("native bridge closed");
  const request = makeDesktopMicrophonePermission(
    () => Promise.reject(failure),
    () => true,
  );
  await assert.rejects(request(), failure);
});
