import assert from "node:assert/strict";
import test from "node:test";

import { statusVocabulary } from "./content-catalog.ts";
import { toneForStatus } from "./status-tone.ts";

void test("every status label maps to its distinct badge tone", () => {
  assert.deepEqual(
    statusVocabulary.map((status) => [status, toneForStatus(status)]),
    [
      ["deprecated", "info"],
      ["implemented", "success"],
      ["planned", "neutral"],
      ["source-implemented candidate", "warning"],
      ["unsupported", "danger"],
    ],
  );
  const tones = new Set(statusVocabulary.map(toneForStatus));
  assert.equal(tones.size, statusVocabulary.length);
});
