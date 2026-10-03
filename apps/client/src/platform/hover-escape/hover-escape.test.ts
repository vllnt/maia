import assert from "node:assert/strict";
import test from "node:test";

import { dismissOnEscape as nativeDismissOnEscape } from "./hover-escape.ts";
import { escapeDismissal } from "./hover-escape.web.ts";

const keydown = (key: string): Event => {
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperty(event, "key", { value: key });
  return event;
};

void test("Escape dismisses what a hovered control shows before the command keyboard sees it", () => {
  const target = new EventTarget();
  const dismissOnEscape = escapeDismissal(target);
  const handledByCommands: string[] = [];
  // The command keyboard subscribes later and skips keys already handled.
  target.addEventListener(
    "keydown",
    (event) => {
      if (!event.defaultPrevented)
        handledByCommands.push(String(Reflect.get(event, "key")));
    },
    true,
  );
  let dismissed = 0;
  const unregister = dismissOnEscape(() => {
    dismissed += 1;
  });
  target.dispatchEvent(keydown("a"));
  const escape = keydown("Escape");
  target.dispatchEvent(escape);
  assert.equal(dismissed, 1);
  assert.equal(escape.defaultPrevented, true);
  assert.deepEqual(handledByCommands, ["a"]);
  unregister();
  target.dispatchEvent(keydown("Escape"));
  assert.equal(dismissed, 1);
  assert.deepEqual(handledByCommands, ["a", "Escape"]);
});

void test("native builds register nothing", () => {
  const unregister = nativeDismissOnEscape(() => {
    assert.fail("native has no Escape listener");
  });
  unregister();
});
