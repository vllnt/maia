import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = async (name: string): Promise<string> =>
  readFile(new URL(name, import.meta.url), "utf8");

void test("coordinator chrome stays a portable client projection", async () => {
  const [shell, sidebar, inspector, model] = await Promise.all([
    source("coordinator-shell.tsx"),
    source("coordinator-sidebar.tsx"),
    source("coordinator-inspector.tsx"),
    source("coordinator-layout-model.ts"),
  ]);
  const combined = [shell, sidebar, inspector].join("\n");
  assert.doesNotMatch(combined, /workspace-fixture|prototypeFixture/u);
  assert.doesNotMatch(combined, /@tauri-apps|invokeNative|maia-desktop/u);
  assert.doesNotMatch(combined, /@maiaos\/node|services\/node/u);
  assert.doesNotMatch(
    combined,
    /Load Node context|Workspace projection|Focus project|None/u,
  );
  assert.match(shell, /Coordinator chat/u);
  assert.match(sidebar, /Coordinator navigation/u);
  assert.match(inspector, /Coordinator inspector/u);
  assert.match(model, /COORDINATOR_WIDE_MIN_WIDTH = 1200/u);
});
