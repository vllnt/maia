import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = async (relativePath: string): Promise<string> =>
  readFile(new URL(relativePath, import.meta.url), "utf8");

void test("route hydrates and selects only through one authoritative scope boundary", async () => {
  const [route, boundary] = await Promise.all([
    source("../../cockpit/pages/voice-page.tsx"),
    source("./boundary.tsx"),
  ]);

  assert.match(route, /<WorkspaceScopeBoundary\s*\/>/u);
  assert.match(boundary, /service\.refresh\(\)/u);
  assert.match(boundary, /service\.select\(/u);
  assert.match(
    boundary,
    /setPendingSelection\([\s\S]*setState\(\{ kind: "loading" \}\)/u,
  );
  assert.match(boundary, /useEffect\(\(\) => \{[\s\S]*selectWorkspaceFocus/u);
  assert.match(boundary, /input\.reconcile\(\)/u);
  assert.match(boundary, /key=\{state\.scope\.key\}/u);
  assert.match(boundary, /scope=\{state\.scope\}/u);
});

void test("ready scope key and exact Node prompt reach the realtime mount and config", async () => {
  const [cockpit, gateway] = await Promise.all([
    source("../../voice/cockpit/cockpit.tsx"),
    source("../../voice/connection/gateway-session.web.tsx"),
  ]);

  assert.match(cockpit, /key=\{`\$\{scope\.key\}\/realtime\//u);
  assert.match(
    cockpit,
    /orchestratorContext=\{controller\.orchestratorContext\}/u,
  );
  assert.doesNotMatch(cockpit, /scope\.voiceSystemPrompt/u);
  assert.match(
    gateway,
    /instructions: props\.orchestratorContext\.systemPrompt/u,
  );
  assert.match(gateway, /props\.orchestrator[\s\S]*\.call\(/u);
  assert.doesNotMatch(
    gateway,
    /instructions:\s*["']/u,
    "the Gateway must not substitute a renderer-authored static prompt",
  );
});
