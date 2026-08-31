import assert from "node:assert/strict";
import test from "node:test";

import { presentationStateAccessibility } from "./presentation-state-accessibility.ts";

const ariaBusyProperty = "aria-busy" as const;

void test("presentation states expose bounded live-region semantics", () => {
  assert.deepEqual(presentationStateAccessibility("loading"), {
    accessibilityLiveRegion: "polite",
    accessibilityState: { busy: true },
    [ariaBusyProperty]: true,
    role: "status",
  });
  assert.deepEqual(presentationStateAccessibility("empty"), {
    accessibilityLiveRegion: "polite",
    role: "status",
  });
  assert.deepEqual(presentationStateAccessibility("error"), {
    accessibilityLiveRegion: "assertive",
    role: "alert",
  });
});
