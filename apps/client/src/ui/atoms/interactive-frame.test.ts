import assert from "node:assert/strict";
import test from "node:test";

import { interactiveAccessibilityProps } from "./interactive-frame-accessibility.ts";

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
