import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = async (relativePath: string): Promise<string> =>
  readFile(new URL(relativePath, import.meta.url), "utf8");

void test("route hydrates one authoritative scope boundary without inventing selection", async () => {
  const [route, boundary] = await Promise.all([
    source("../../app/index.tsx"),
    source("./workspace-scope-boundary.tsx"),
  ]);

  assert.match(route, /<WorkspaceScopeBoundary\s*\/>/u);
  assert.match(boundary, /service\.refresh\(\)/u);
  assert.doesNotMatch(boundary, /\.select\(/u);
  assert.match(
    boundary,
    /<VoiceSessionCockpit key=\{state\.scope\.key\} scope=\{state\.scope\}/u,
  );
});

void test("ready scope key and exact prompt reach the realtime mount and config", async () => {
  const [cockpit, gateway] = await Promise.all([
    source("../voice/voice-session-cockpit.tsx"),
    source("../voice/gateway-realtime-session.web.tsx"),
  ]);

  assert.match(cockpit, /key=\{`\$\{scope\.key\}\/realtime\//u);
  assert.match(cockpit, /systemPrompt=\{scope\.voiceSystemPrompt\}/u);
  assert.match(gateway, /instructions: systemPrompt/u);
  assert.doesNotMatch(
    gateway,
    /instructions:\s*["']/u,
    "the Gateway must not substitute a caller-authored static prompt",
  );
});
