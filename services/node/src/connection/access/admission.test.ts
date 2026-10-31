import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import {
  grantTestConnection,
  grantTestConnections,
  poolTestConnections,
  seedTestConnection,
} from "../../testing/connection-access.js";
import { seedSessionTestProject } from "../../testing/database.js";

import {
  findGrantRefusal,
  grantedConnectionIds,
  requireConnectionGrant,
  resolveConnectionChoice,
} from "./admission.js";

const project = { id: "project_01", kind: "project" } as const;
const workspace = { id: "container_01", kind: "workspace" } as const;

const openNode = () => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2026-10-01T00:00:00.000Z");
  seedSessionTestProject(database, project.id);
  seedSessionTestProject(database, "project_02");
  return database;
};

describe("Connection grants at admission", () => {
  it("admits work on an account granted to the Project or its Workspace", () => {
    const database = openNode();
    const direct = seedTestConnection(database, "codex-direct");
    const shared = seedTestConnection(database, "codex-shared");
    grantTestConnection(database, direct, project);
    grantTestConnection(database, shared, workspace);
    expect(() => {
      requireConnectionGrant(database, {
        connectionId: direct,
        projectId: project.id,
      });
      requireConnectionGrant(database, {
        connectionId: shared,
        projectId: project.id,
      });
    }).not.toThrow();
  });

  it("refuses an account no grant offers the Project", () => {
    const database = openNode();
    const direct = seedTestConnection(database, "codex-direct");
    const shared = seedTestConnection(database, "codex-shared");
    const ungranted = seedTestConnection(database, "codex-ungranted");
    grantTestConnection(database, direct, {
      id: "project_02",
      kind: "project",
    });
    grantTestConnection(database, shared, {
      id: "container_02",
      kind: "workspace",
    });
    [direct, shared, ungranted].forEach((connectionId) => {
      expect(() => {
        requireConnectionGrant(database, {
          connectionId,
          projectId: project.id,
        });
      }).toThrow(/not granted to Project project_01/u);
    });
  });

  it("refuses an account once its grant is revoked", () => {
    const database = openNode();
    const account = seedTestConnection(database, "codex-work");
    grantTestConnection(database, account, project);
    database.exec(
      "UPDATE connection_grants SET state = 'revoked', revision = 2",
    );
    expect(() => {
      requireConnectionGrant(database, {
        connectionId: account,
        projectId: project.id,
      });
    }).toThrow(/not granted/u);
    expect(grantedConnectionIds(database, project.id).size).toBe(0);
  });

  it("checks nothing for work without an account", () => {
    expect(() => {
      requireConnectionGrant(openNode(), { projectId: project.id });
    }).not.toThrow();
  });
});

const setup = () => {
  const database = openNode();
  const [a, b, c] = ["codex-a", "codex-b", "codex-c"].map((name) =>
    seedTestConnection(database, name),
  );
  if (a === undefined || b === undefined || c === undefined)
    throw new Error("Three accounts were expected.");
  return { a, b, c, database };
};

const ids = (choice: { connectionIds: ReadonlySet<string> }) =>
  [...choice.connectionIds].toSorted();

describe("Connection choice", () => {
  it("offers every granted account when no pool is set", () => {
    const { a, b, database } = setup();
    grantTestConnection(database, a, project);
    grantTestConnection(database, b, workspace);
    expect(ids(resolveConnectionChoice(database, project.id))).toEqual([a, b]);
    expect(ids(resolveConnectionChoice(database, "project_02"))).toEqual([]);
  });

  it("narrows the grants to the Project's pool", () => {
    const { a, b, c, database } = setup();
    grantTestConnections(database, [a, b, c], project);
    poolTestConnections(database, project, { members: [b, c], mode: "rotate" });
    expect(ids(resolveConnectionChoice(database, project.id))).toEqual([b, c]);
  });

  it("lets the Project's pool override its Workspace's", () => {
    const { a, b, database } = setup();
    grantTestConnections(database, [a, b], workspace);
    grantTestConnection(database, a, project);
    poolTestConnections(database, workspace, { members: [b], mode: "single" });
    expect(ids(resolveConnectionChoice(database, project.id))).toEqual([b]);
    poolTestConnections(database, project, { members: [a], mode: "single" });
    expect(ids(resolveConnectionChoice(database, project.id))).toEqual([a]);
    expect(ids(resolveConnectionChoice(database, "project_02"))).toEqual([]);
  });

  it("lets an off pool defer to the next scope", () => {
    const { a, b, database } = setup();
    grantTestConnections(database, [a, b], workspace);
    grantTestConnection(database, a, project);
    poolTestConnections(database, workspace, { members: [b], mode: "single" });
    poolTestConnections(database, project, { members: [], mode: "off" });
    expect(ids(resolveConnectionChoice(database, project.id))).toEqual([b]);
  });

  it("drops a pool member whose grant is gone", () => {
    const { a, b, database } = setup();
    grantTestConnection(database, a, project);
    poolTestConnections(database, project, { members: [a, b], mode: "rotate" });
    expect(ids(resolveConnectionChoice(database, project.id))).toEqual([a]);
  });
});

const upgradedNode = (projectIds: readonly string[]) => {
  const recordedAt = "2026-10-01T00:00:00.000Z";
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 60, recordedAt);
  projectIds.forEach((projectId) => {
    seedSessionTestProject(database, projectId);
  });
  const connectionId = seedTestConnection(database, "codex-work");
  applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
  return { connectionId, database };
};

describe("Connection grants after an upgrade", () => {
  it("keeps the Sessions of a sole Workspace working", () => {
    const { connectionId, database } = upgradedNode([project.id]);
    expect(
      findGrantRefusal(database, { connectionId, projectId: project.id }),
    ).toBeUndefined();
  });

  it("refuses each Workspace of a multi-org Node until an operator grants the account", () => {
    const { connectionId, database } = upgradedNode([project.id, "project_02"]);
    const refusal = (projectId: string) =>
      findGrantRefusal(database, { connectionId, projectId });
    expect(refusal(project.id)).toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining(
        `maia connection grant set ${connectionId} --project ${project.id}`,
      ),
    });
    expect(refusal("project_02")).toMatchObject({
      code: "configuration_invalid",
    });
    grantTestConnection(database, connectionId, workspace);
    expect(refusal(project.id)).toBeUndefined();
    expect(refusal("project_02")).toMatchObject({
      code: "configuration_invalid",
    });
  });
});
