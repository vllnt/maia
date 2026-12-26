import type { Session } from "@maiaos/sdk";

/** The fake Node's clock: it stamps every seeded record with this instant. */
export const at = "2026-10-02T10:00:00.000Z";

export type FakeFixture = {
  readonly connections?: number;
  readonly projectsPerWorkspace: number;
  readonly sessionsPerProject: number;
  readonly workspaces: number;
};

const seedSession = (project: number, index: number): Session => ({
  createdAt: at,
  id: `session_${String(project)}_${String(index)}`,
  projectId: `project_${String(project)}`,
  revision: "3",
  schemaVersion: 4,
  state: index === 0 && project % 5 === 0 ? "failed" : "idle",
  updatedAt: `2026-10-02T09:${String(index % 60).padStart(2, "0")}:00.000Z`,
  workspaceId: `workspace_${String(project)}`,
  workspaceRevision: "1",
});

export const seedSessions = (fixture: FakeFixture): readonly Session[] =>
  Array.from(
    { length: fixture.workspaces * fixture.projectsPerWorkspace },
    (_, project) =>
      Array.from({ length: fixture.sessionsPerProject }, (__, index) =>
        seedSession(project, index),
      ),
  ).flat();

export const containers = (fixture: FakeFixture) =>
  Array.from({ length: fixture.workspaces }, (_, index) => ({
    createdAt: at,
    id: `container_${String(index)}`,
    name: `Workspace ${String(index)}`,
    revision: "1",
    schemaVersion: "maia.container/v1",
    updatedAt: at,
  }));

/** The protocol's "no limit window" is JSON null. */
const NO_LIMIT = JSON.parse("null") as unknown;

export const connections = (fixture: FakeFixture) =>
  Array.from({ length: fixture.connections ?? 1 }, (_, index) => ({
    configRoot: { kind: "system-default" },
    connectionId: `connection_${String(index)}`,
    createdAt: at,
    executor: index % 2 === 0 ? "codex-cli" : "claude-code",
    limitedUntil: NO_LIMIT,
    maxConcurrentSessions: 2,
    name: `account-${String(index)}`,
    revision: "1",
    schemaVersion: "maia.connection/v1",
    state: "enabled",
    updatedAt: at,
  }));
