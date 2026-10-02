import assert from "node:assert/strict";
import test from "node:test";

import {
  controlVisualState,
  interactiveAccessibilityProps,
} from "./interactive-frame-accessibility.ts";

void test("interactive atoms project native Pressable accessibility semantics", () => {
  assert.deepEqual(
    interactiveAccessibilityProps({
      disabled: false,
      label: "Create terminal",
    }),
    {
      accessibilityLabel: "Create terminal",
      accessibilityRole: "button",
      accessibilityState: { disabled: false },
      disabled: false,
    },
  );
  assert.deepEqual(
    interactiveAccessibilityProps({ disabled: true, label: "Create terminal" }),
    {
      accessibilityLabel: "Create terminal",
      accessibilityRole: "button",
      accessibilityState: { disabled: true },
      disabled: true,
    },
  );
  assert.deepEqual(
    interactiveAccessibilityProps({
      disabled: false,
      label: "Terminal 1",
      role: "tab",
      selected: true,
    }),
    {
      accessibilityLabel: "Terminal 1",
      accessibilityRole: "tab",
      accessibilityState: { disabled: false, selected: true },
      disabled: false,
    },
  );
});

const rest = { disabled: false, hovered: false, pressed: false } as const;

void test("controls tint, dim or flatten by kind and state", () => {
  assert.equal(controlVisualState({ ...rest, kind: "surface" }), "rest");
  assert.equal(
    controlVisualState({ ...rest, hovered: true, kind: "surface" }),
    "hover",
  );
  assert.equal(
    controlVisualState({
      ...rest,
      hovered: true,
      kind: "quiet",
      pressed: true,
    }),
    "pressed",
  );
  assert.equal(
    controlVisualState({ ...rest, kind: "filled", pressed: true }),
    "filled",
  );
  assert.equal(
    controlVisualState({ ...rest, kind: "quiet", toggled: true }),
    "toggled",
  );
  assert.equal(
    controlVisualState({
      ...rest,
      disabled: true,
      hovered: true,
      kind: "filled",
    }),
    "disabled",
  );
  assert.equal(
    controlVisualState({ ...rest, disabled: true, kind: "quiet" }),
    "rest",
  );
});
