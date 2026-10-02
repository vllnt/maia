import { SESSION_SCHEMA_VERSION } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { projectPersistedSession } from "./persisted-session.js";

const createdAt = "2026-08-10T08:00:00.000Z";
const base = {
  createdAt,
  id: "session_legacy",
  projectId: "project_legacy",
  revision: "3",
  state: "running",
  updatedAt: createdAt,
  workspaceId: "workspace_legacy",
  workspaceRevision: "2",
} as const;

const projected = {
  ...base,
  schemaVersion: SESSION_SCHEMA_VERSION,
};

describe("persisted Session compatibility projection", () => {
  it.each([
    {
      label: "schema-v2 Codex",
      value: { ...base, runtime: "codex", schemaVersion: 2 },
    },
    {
      label: "schema-v3 Codex",
      value: {
        ...base,
        profile: "codex",
        runtime: "codex",
        schemaVersion: 3,
      },
    },
    {
      label: "schema-v3 Pi RPC",
      value: {
        ...base,
        profile: "pi-rpc",
        runtime: "pi",
        schemaVersion: 3,
      },
    },
    { label: "schema-v4 fixed Pi", value: projected },
  ])("projects a durable $label result to neutral schema v4", ({ value }) => {
    const session = projectPersistedSession(value);
    expect(session).toEqual(projected);
    expect(session).not.toHaveProperty("profile");
    expect(session).not.toHaveProperty("runtime");
  });

  it.each([
    {
      ...base,
      profile: "pi-rpc",
      runtime: "codex",
      schemaVersion: 3,
    },
    {
      ...base,
      profile: "codex",
      runtime: "pi",
      schemaVersion: 3,
    },
    { ...base, runtime: "codex", schemaVersion: 1 },
    { ...base, runtime: "other", schemaVersion: 2 },
  ])("rejects a corrupt durable identity or version", (value) => {
    expect(() => projectPersistedSession(value)).toThrow(
      expect.objectContaining({ code: "storage_corrupt" }),
    );
  });
});
