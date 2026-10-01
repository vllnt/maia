import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const view = readFileSync(
  new URL("voice-session-view.tsx", import.meta.url),
  "utf8",
);
const selector = readFileSync(
  new URL("managed-session-selector.tsx", import.meta.url),
  "utf8",
);

void test("managed text is mounted before optional voice and advanced controls", () => {
  assert.ok(
    view.indexOf("<ManagedSessionSelector") < view.indexOf("<BottomControls"),
  );
  assert.ok(
    !view.includes('(advanced || props.managed.turn.status !== "idle")'),
  );
  assert.ok(view.includes("No microphone needed"));
});

void test("system appearance is independent of window width", () => {
  const provider = readFileSync(
    new URL("../../ui/theme/design-system-provider.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(!provider.includes("useWindowDimensions"));
  assert.ok(provider.includes('appearance === "dark" ? "dark" : "light"'));
});

void test("unavailable text and external relay are explicit, not fake chat", () => {
  assert.ok(selector.includes("Managed text unavailable on this platform"));
  assert.ok(view.includes("External Pi Relay · review only"));
  assert.ok(selector.includes("Preview request"));
  assert.ok(selector.includes("Confirm managed send"));
  assert.ok(selector.includes("Not completed."));
});
