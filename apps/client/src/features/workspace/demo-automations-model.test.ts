import assert from "node:assert/strict";
import test from "node:test";

import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";

import {
  demoAutomationRows,
  demoFieldLimits,
  demoScopeKey,
  initialDemoAutomations,
  reduceDemoAutomations,
} from "./demo-automations-model.ts";

const scope = {
  authority: { method: "workspace.context.show" },
  context: {
    contextRevision: "1",
    schemaVersion: 1,
    systemPromptInput: {
      contextRevision: "1",
      focus: { projectId: "project_01", repositoryId: "repository_01" },
      members: [
        {
          projectId: "project_01",
          projectRevision: "1",
          repositoryId: "repository_01",
          repositoryRevision: "1",
        },
      ],
      schemaVersion: 1,
      workspaceId: "workspace_01",
      workspaceRevision: "1",
    },
    updatedAt: "2026-09-03T00:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  },
  key: "workspace_01/1/1",
  schemaVersion: 1,
  workspace: {
    createdAt: "2026-09-03T00:00:00.000Z",
    id: "workspace_01",
    kind: "local-main",
    name: "Main",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: "2026-09-03T00:00:00.000Z",
  },
} as const satisfies WorkspaceScope;

void test("scope identity is exact and missing membership fails closed", () => {
  assert.equal(
    demoScopeKey(scope, "workspace"),
    '["workspace","workspace_01"]',
  );
  assert.equal(
    demoScopeKey(scope, "project"),
    '["project","workspace_01","project_01"]',
  );
  assert.equal(
    demoScopeKey(
      {
        ...scope,
        context: {
          ...scope.context,
          systemPromptInput: {
            ...scope.context.systemPromptInput,
            members: [],
          },
        },
      },
      "project",
    ),
    undefined,
  );
});

void test("demo creation validates, cancels and isolates exact scope keys", () => {
  let state = reduceDemoAutomations(initialDemoAutomations, {
    scopeKey: "workspace:a",
    type: "open",
  });
  state = reduceDemoAutomations(state, {
    scopeKey: "workspace:a",
    type: "submit",
  });
  assert.equal(state.form?.error, "Complete all three fields.");
  state = (["name", "instruction", "schedule"] as const).reduce(
    (current, field) =>
      reduceDemoAutomations(current, { field, type: "edit", value: " demo " }),
    state,
  );
  state = reduceDemoAutomations(state, {
    scopeKey: "workspace:a",
    type: "submit",
  });
  assert.equal(demoAutomationRows(state, "workspace:a").length, 2);
  assert.equal(demoAutomationRows(state, "project:a").length, 1);
  assert.equal(demoAutomationRows(state, "workspace:b").length, 1);
  assert.equal(state.entries[0]?.automation.status, "Not scheduled");
  assert.equal(state.entries[0]?.automation.name, "demo");
  assert.equal(state.form, undefined);
  state = reduceDemoAutomations(state, { scopeKey: "project:a", type: "open" });
  state = reduceDemoAutomations(state, { type: "cancel" });
  assert.equal(state.form, undefined);
  assert.equal(state.entries.length, 1);
});

void test("per-scope and total entry limits reject further creation", () => {
  const automation = {
    instruction: "Do nothing",
    name: "Demo",
    schedule: "Never",
    status: "Not scheduled",
  } as const;
  [10, 40].forEach((length) => {
    const entries = Array.from({ length }, (_, index) => ({
      automation,
      scopeKey: length === 10 ? "a" : String(index),
    }));
    let state = reduceDemoAutomations(
      { entries },
      { scopeKey: "a", type: "open" },
    );
    state = (["name", "instruction", "schedule"] as const).reduce(
      (current, field) =>
        reduceDemoAutomations(current, { field, type: "edit", value: "demo" }),
      state,
    );
    state = reduceDemoAutomations(state, { scopeKey: "a", type: "submit" });
    assert.equal(state.entries.length, length);
    assert.match(state.form?.error ?? "", /limit reached/u);
  });
});

void test("demo drafts are bounded and stale scope submission is rejected", () => {
  let state = reduceDemoAutomations(initialDemoAutomations, {
    scopeKey: "a",
    type: "open",
  });
  state = reduceDemoAutomations(state, {
    field: "name",
    type: "edit",
    value: "x".repeat(1000),
  });
  assert.equal(state.form?.draft.name.length, demoFieldLimits.name);
  state = reduceDemoAutomations(state, { scopeKey: "b", type: "submit" });
  assert.equal(state.entries.length, 0);
  assert.equal(state.form, undefined);
  assert.equal(demoScopeKey(undefined, "workspace"), undefined);
  assert.equal(demoScopeKey(undefined, "project"), undefined);
});
