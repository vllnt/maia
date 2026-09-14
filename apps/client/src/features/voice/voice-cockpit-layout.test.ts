import assert from "node:assert/strict";
import test from "node:test";

import {
  projectVoiceCockpitLayout,
  VOICE_COCKPIT_COMPACT_MAX_WIDTH,
} from "./voice-cockpit-layout.ts";

void test("keeps narrow phone cockpits compact at every height", () => {
  assert.equal(
    projectVoiceCockpitLayout({ height: 844, width: 390 }),
    "compact",
  );
  assert.equal(
    projectVoiceCockpitLayout({ height: 390, width: 390 }),
    "compact",
  );
});

void test("uses horizontal space in phone landscape and wider windows", () => {
  assert.equal(projectVoiceCockpitLayout({ height: 390, width: 844 }), "wide");
  assert.equal(
    projectVoiceCockpitLayout({
      height: 1024,
      width: VOICE_COCKPIT_COMPACT_MAX_WIDTH,
    }),
    "compact",
  );
  assert.equal(
    projectVoiceCockpitLayout({
      height: 500,
      width: VOICE_COCKPIT_COMPACT_MAX_WIDTH + 1,
    }),
    "wide",
  );
});
