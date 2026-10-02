import assert from "node:assert/strict";
import test from "node:test";

import type { DictationState } from "@maiaos/client-core/dictation";

import {
  dockField,
  localeShortName,
  micGlyph,
  ringStyle,
} from "./presentation.ts";

const origin = { draft: "", selection: { end: 0, start: 0 } };
const idle: DictationState = { locale: "auto", phase: { kind: "idle" } };
const listening: DictationState = {
  locale: "fr-FR",
  phase: { kind: "listening", level: 0.5, origin, partial: "" },
};
const transcribing: DictationState = {
  locale: "en-US",
  phase: { kind: "transcribing", origin, partial: "Hello" },
};

void test("the microphone shows start, stop and a busy transcription", () => {
  assert.equal(micGlyph(idle), "mic");
  assert.equal(micGlyph(listening), "micOff");
  assert.equal(micGlyph(transcribing), "loaderCircle");
  assert.equal(
    micGlyph({
      locale: "auto",
      phase: { kind: "error", reason: "permission_denied" },
    }),
    "mic",
  );
});

void test("the language toggle reads Auto, EN or FR", () => {
  assert.equal(localeShortName("auto"), "Auto");
  assert.equal(localeShortName("en-US"), "EN");
  assert.equal(localeShortName("fr-FR"), "FR");
});

void test("the level ring follows the voice and stays still under reduced motion", () => {
  assert.deepEqual(ringStyle(0, false), { opacity: 0.35, scale: 1 });
  assert.deepEqual(ringStyle(1, false), { opacity: 1, scale: 1.12 });
  assert.deepEqual(ringStyle(0, true), ringStyle(1, true));
  assert.deepEqual(ringStyle(1, true), { opacity: 1, scale: 1 });
});

void test("while listening the field takes no typing and says Listening…", () => {
  assert.deepEqual(dockField(listening, { editable: false, value: "" }), {
    placeholder: "Listening…",
    readOnly: true,
    value: "",
  });
  assert.deepEqual(
    dockField(transcribing, { editable: false, value: "Hello" }),
    { readOnly: true, value: "Hello" },
  );
  assert.deepEqual(
    dockField(idle, { editable: true, value: "typed" }, { end: 5, start: 5 }),
    { readOnly: false, selection: { end: 5, start: 5 }, value: "typed" },
  );
});
