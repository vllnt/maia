import assert from "node:assert/strict";
import test from "node:test";

import { dismissOnKey as nativeDismissOnKey } from "./hover-escape.ts";
import { keyDismissal } from "./hover-escape.web.ts";

const keydown = (key: string): Event => {
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperty(event, "key", { value: key });
  return event;
};

/** A target whose later listener stands for the command keyboard. */
const withCommands = () => {
  const target = new EventTarget();
  const dismissOnKey = keyDismissal(target);
  const commands: string[] = [];
  target.addEventListener(
    "keydown",
    (event) => {
      if (!event.defaultPrevented)
        commands.push(String(Reflect.get(event, "key")));
    },
    true,
  );
  return { commands, dismissOnKey, target };
};

void test("Escape hides what a hovered control shows before the command keyboard sees it", () => {
  const { commands, dismissOnKey, target } = withCommands();
  let dismissed = 0;
  const unregister = dismissOnKey(() => {
    dismissed += 1;
  });
  const escape = keydown("Escape");
  target.dispatchEvent(escape);
  assert.equal(dismissed, 1);
  assert.equal(escape.defaultPrevented, true);
  assert.deepEqual(commands, []);
  unregister();
  target.dispatchEvent(keydown("Escape"));
  assert.equal(dismissed, 1);
  assert.deepEqual(commands, ["Escape"]);
});

void test("another key hides it too and still reaches the command keyboard", () => {
  const { commands, dismissOnKey, target } = withCommands();
  let dismissed = 0;
  dismissOnKey(() => {
    dismissed += 1;
  });
  const shortcut = keydown("k");
  target.dispatchEvent(shortcut);
  assert.equal(dismissed, 1);
  assert.equal(shortcut.defaultPrevented, false);
  assert.deepEqual(commands, ["k"]);
});

void test("native builds register nothing", () => {
  const unregister = nativeDismissOnKey(() => {
    assert.fail("native has no key listener");
  });
  unregister();
});
