import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import type { ProjectMetadataRequest } from "../../contract/index.js";
import {
  executeContainerStoreRequest,
  insertContainer,
} from "../store/index.js";
import { showProject } from "../store/index.js";

import { executeProjectMetadataStoreRequest } from "./project-metadata-store.js";

const now = "2026-09-17T12:00:00.000Z";
const later = "2026-09-17T12:01:00.000Z";
const actorId = "actor_local_user";
const containerId = "container_team";
const withDatabase = (test: (database: DatabaseSync) => void) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (db) =>
        Effect.sync(() => {
          db.close();
        }),
    );
    yield* Effect.sync(() => {
      configureDatabase(database);
      applyMigrations(database, LATEST_SCHEMA_VERSION, now);
      insertContainer(database, {
        createdAt: now,
        id: containerId,
        name: "Workspace",
        revision: "1",
        schemaVersion: "maia.container/v1",
        updatedAt: now,
      });
      database
        .prepare("INSERT INTO aggregate_revisions VALUES ('container', ?, 1)")
        .run(containerId);
      test(database);
    });
  }).pipe(Effect.scoped);
const run = (
  database: DatabaseSync,
  request: ProjectMetadataRequest,
  options: { readonly actor?: string; readonly time?: string } = {},
) =>
  executeProjectMetadataStoreRequest(
    { actorId: options.actor ?? actorId, database, now: options.time ?? now },
    request,
  );
const preview = (
  database: DatabaseSync,
  commandId = "command_create",
  expectedContainerRevision = "1",
) => {
  const value = run(database, {
    method: "project.create.preview",
    parameters: {
      commandId,
      containerId,
      expectedContainerRevision,
      name: "  Project  ",
    },
  });
  if (value.method !== "project.create.preview")
    throw new Error("Unexpected preview.");
  return value;
};
const confirmation = (
  value: ReturnType<typeof preview>,
): Extract<ProjectMetadataRequest, { method: "project.create.confirm" }> => ({
  method: "project.create.confirm",
  parameters: {
    commandId: value.commandId,
    containerId: value.containerId,
    expectedContainerRevision: value.expectedContainerRevision,
    inputDigest: value.inputDigest,
    name: value.name,
    proof: value.proof,
  },
});
const create = (
  database: DatabaseSync,
  commandId = "command_create",
  expectedContainerRevision = "1",
) => {
  const result = run(
    database,
    confirmation(preview(database, commandId, expectedContainerRevision)),
  );
  if (result.method !== "project.create.confirm")
    throw new Error("Unexpected confirmation.");
  return result;
};
const rename = (
  database: DatabaseSync,
  projectId: string,
  options: {
    readonly commandId?: string;
    readonly expectedRevision?: string;
  } = {},
) => {
  const { commandId = "command_rename", expectedRevision = "1" } = options;
  const result = run(database, {
    method: "project.rename.preview",
    parameters: {
      commandId,
      containerId,
      expectedRevision,
      name: "Renamed",
      projectId,
    },
  });
  if (result.method !== "project.rename.preview")
    throw new Error("Unexpected rename.");
  return {
    method: "project.rename.confirm",
    parameters: {
      commandId,
      containerId,
      expectedRevision,
      inputDigest: result.inputDigest,
      name: result.name,
      projectId,
      proof: result.proof,
    },
  } as const;
};
const rows = (database: DatabaseSync, table: string) =>
  database.prepare(`SELECT * FROM ${table}`).all();

it.effect(
  "rejects a rename preview after the clock moves behind the Project",
  () =>
    withDatabase((database) => {
      const created = create(database);
      const before = rows(database, "project_metadata_previews");
      expect(() =>
        run(
          database,
          {
            method: "project.rename.preview",
            parameters: {
              commandId: "command_backwards",
              containerId,
              expectedRevision: "1",
              name: "Renamed",
              projectId: created.project.id,
            },
          },
          { time: "2026-09-17T11:59:55.000Z" },
        ),
      ).toThrow("authority");
      expect(rows(database, "project_metadata_previews")).toEqual(before);
      expect(showProject(database, created.project.id).project).toEqual(
        created.project,
      );
    }),
);

it.effect(
  "a retained backwards-clock preview cannot commit an unreadable rename receipt",
  () =>
    withDatabase((database) => {
      const created = create(database);
      const request = rename(database, created.project.id);
      // Model a still-valid preview retained by the earlier implementation during rollback.
      database
        .prepare(
          "UPDATE project_metadata_previews SET preview_json = json_set(preview_json, '$.issuedAt', ?)",
        )
        .run("2026-09-17T11:59:50.000Z");
      const tables = [
        "projects",
        "project_metadata_previews",
        "command_receipts",
        "aggregate_revisions",
      ];
      const before = tables.map((table) => rows(database, table));
      expect(() =>
        run(database, request, { time: "2026-09-17T11:59:55.000Z" }),
      ).toThrow("authority");
      expect(tables.map((table) => rows(database, table))).toEqual(before);
      const accepted = run(database, request, {
        time: "2026-09-17T12:00:01.000Z",
      });
      expect(accepted).toMatchObject({
        delivery: "new",
        project: {
          createdAt: now,
          revision: "2",
          updatedAt: "2026-09-17T12:00:01.000Z",
        },
      });
      expect(run(database, request, { time: later })).toEqual({
        ...accepted,
        delivery: "duplicate",
      });
    }),
);

it.effect("rejects a Project create preview behind its parent clock", () =>
  withDatabase((database) => {
    const before = rows(database, "project_metadata_previews");
    expect(() =>
      run(
        database,
        {
          method: "project.create.preview",
          parameters: {
            commandId: "command_backwards_create",
            containerId,
            expectedContainerRevision: "1",
            name: "Project",
          },
        },
        { time: "2026-09-17T11:59:55.000Z" },
      ),
    ).toThrow("authority");
    expect(rows(database, "project_metadata_previews")).toEqual(before);
  }),
);

it.effect(
  "retained create proofs cannot corrupt parent timestamps and recover with the same command",
  () =>
    withDatabase((database) => {
      const request = confirmation(preview(database));
      database
        .prepare(
          "UPDATE project_metadata_previews SET preview_json = json_set(preview_json, '$.issuedAt', ?)",
        )
        .run("2026-09-17T11:59:50.000Z");
      const tables = [
        "containers",
        "projects",
        "project_metadata_previews",
        "command_receipts",
        "aggregate_revisions",
      ];
      const before = tables.map((table) => rows(database, table));
      expect(() =>
        run(database, request, { time: "2026-09-17T11:59:55.000Z" }),
      ).toThrow("authority");
      expect(tables.map((table) => rows(database, table))).toEqual(before);
      expect(() =>
        executeContainerStoreRequest(
          { actorId, database, now },
          { method: "container.list", parameters: { limit: 1 } },
        ),
      ).not.toThrow();
      const accepted = run(database, request, {
        time: "2026-09-17T12:00:01.000Z",
      });
      expect(accepted).toMatchObject({
        containerRevision: "2",
        delivery: "new",
      });
      expect(run(database, request, { time: later })).toEqual({
        ...accepted,
        delivery: "duplicate",
      });
    }),
);

it.effect(
  "guards updatedAt even when creation predates the rolled-back clock",
  () =>
    withDatabase((database) => {
      const created = create(database);
      database
        .prepare("UPDATE containers SET updated_at = ?")
        .run("2026-09-17T12:00:10.000Z");
      database
        .prepare("UPDATE projects SET updated_at = ?")
        .run("2026-09-17T12:00:10.000Z");
      (
        [
          {
            method: "project.create.preview",
            parameters: {
              commandId: "command_parent_later",
              containerId,
              expectedContainerRevision: "2",
              name: "Project",
            },
          },
          {
            method: "project.rename.preview",
            parameters: {
              commandId: "command_project_later",
              containerId,
              expectedRevision: "1",
              name: "Renamed",
              projectId: created.project.id,
            },
          },
        ] as const
      ).forEach((request) => {
        expect(() =>
          run(database, request, { time: "2026-09-17T12:00:05.000Z" }),
        ).toThrow("authority");
      });
      expect(rows(database, "project_metadata_previews")).toEqual([]);
    }),
);

it.effect(
  "creates metadata only, renames only the Project and replays original receipts after expiry and subsequent renames",
  () =>
    withDatabase((database) => {
      const prepared = preview(database);
      expect(prepared.name).toBe("Project");
      expect(rows(database, "projects")).toHaveLength(0);
      expect(rows(database, "command_receipts")).toHaveLength(0);
      const request = confirmation(prepared);
      const first = run(database, request);
      expect(first).toMatchObject({
        containerRevision: "2",
        delivery: "new",
        project: {
          createdAt: now,
          id: prepared.projectId,
          revision: "1",
          updatedAt: now,
        },
      });
      expect(showProject(database, prepared.projectId).repositories).toEqual(
        [],
      );
      ["repositories", "workspaces", "workspace_checkouts", "sessions"].forEach(
        (table) => {
          expect(rows(database, table)).toEqual([]);
        },
      );
      const parent = rows(database, "containers");
      const renameRequest = rename(database, prepared.projectId);
      const renamed = run(database, renameRequest);
      expect(renamed).toMatchObject({
        project: { id: prepared.projectId, name: "Renamed", revision: "2" },
      });
      expect(rows(database, "containers")).toEqual(parent);
      expect(run(database, request, { time: later })).toEqual({
        ...first,
        delivery: "duplicate",
      });
      expect(run(database, renameRequest, { time: later })).toEqual({
        ...renamed,
        delivery: "duplicate",
      });
      expect(rows(database, "project_metadata_previews")).toEqual([]);
      expect(JSON.stringify(rows(database, "command_receipts"))).not.toContain(
        prepared.proof,
      );
    }),
);

it.effect(
  "fails closed for changed command bindings, foreign actors, proofs, expiry and nonexistent scope",
  () =>
    withDatabase((database) => {
      const value = preview(database);
      const request = confirmation(value);
      const changed = [
        { name: "Changed" },
        { commandId: "command_other" },
        { containerId: "container_other" },
        { expectedContainerRevision: "2" },
        { inputDigest: `sha256:${"a".repeat(64)}` },
        { proof: "a".repeat(43) },
      ];
      changed.forEach((delta) => {
        expect(() =>
          run(database, {
            ...request,
            parameters: { ...request.parameters, ...delta },
          }),
        ).toThrow();
      });
      expect(() => run(database, request, { actor: "actor_other" })).toThrow();
      expect(() => run(database, request, { time: value.expiresAt })).toThrow();
      expect(() =>
        run(database, request, { time: "2026-09-17T11:59:59.999Z" }),
      ).toThrow();
      expect(rows(database, "projects")).toEqual([]);
      const result = run(database, request);
      expect(result).toMatchObject({ delivery: "new" });
      changed.forEach((delta) => {
        expect(() =>
          run(
            database,
            { ...request, parameters: { ...request.parameters, ...delta } },
            { time: later },
          ),
        ).toThrow();
      });
      expect(() =>
        run(database, request, { actor: "actor_other", time: later }),
      ).toThrow();
      expect(() => preview(database)).toThrow();
    }),
);

it.effect(
  "CAS fences competing creations and renames and wrong Project membership",
  () =>
    withDatabase((database) => {
      const a = preview(database, "command_a");
      const b = preview(database, "command_b");
      run(database, confirmation(a));
      expect(() => run(database, confirmation(b))).toThrow();
      const firstRename = rename(database, a.projectId, {
        commandId: "command_rename_a",
      });
      const staleRename = rename(database, a.projectId, {
        commandId: "command_rename_b",
      });
      run(database, firstRename);
      expect(() => run(database, staleRename)).toThrow();
      const wrong = {
        method: "project.rename.preview",
        parameters: {
          commandId: "command_wrong",
          containerId: "container_absent",
          expectedRevision: "2",
          name: "Wrong",
          projectId: a.projectId,
        },
      } as const;
      expect(() => run(database, wrong)).toThrow();
      expect(() =>
        run(database, {
          ...wrong,
          parameters: {
            ...wrong.parameters,
            containerId,
            projectId: "project_absent",
          },
        }),
      ).toThrow();
      expect(rows(database, "projects")).toHaveLength(1);
      expect(rows(database, "command_receipts")).toHaveLength(2);
    }),
);

it.effect(
  "rolls back Project, parent, journal and proof consumption on insertion failure",
  () =>
    withDatabase((database) => {
      const request = confirmation(preview(database));
      const parent = rows(database, "containers");
      const aggregates = rows(database, "aggregate_revisions");
      database.exec(
        "CREATE TRIGGER reject_project BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'fixture failure'); END",
      );
      expect(() => run(database, request)).toThrow();
      expect(rows(database, "containers")).toEqual(parent);
      expect(rows(database, "aggregate_revisions")).toEqual(aggregates);
      expect(rows(database, "projects")).toEqual([]);
      expect(rows(database, "command_receipts")).toEqual([]);
      expect(rows(database, "domain_events")).toEqual([]);
      expect(rows(database, "project_metadata_previews")).toHaveLength(1);
      database.exec("DROP TRIGGER reject_project");
      expect(run(database, request)).toMatchObject({ delivery: "new" });
    }),
);

it.effect(
  "bounds abandoned previews globally and reclaims expired proofs without creating metadata",
  () =>
    withDatabase((database) => {
      Array.from({ length: 256 }, (_, index) =>
        preview(database, `command_${String(index)}`),
      );
      expect(() => preview(database, "command_overflow")).toThrow();
      expect(rows(database, "project_metadata_previews")).toHaveLength(256);
      expect(rows(database, "projects")).toEqual([]);
      expect(
        run(
          database,
          {
            method: "project.create.preview",
            parameters: {
              commandId: "command_fresh",
              containerId,
              expectedContainerRevision: "1",
              name: "Fresh",
            },
          },
          { time: later },
        ),
      ).toMatchObject({ name: "Fresh" });
      expect(rows(database, "project_metadata_previews")).toHaveLength(1);
    }),
);

it.effect(
  "pages beyond 100 Projects and invalidates cursors after insertion or rename",
  () =>
    withDatabase((database) => {
      Array.from({ length: 101 }, (_, index) =>
        create(database, `command_${String(index)}`, String(index + 1)),
      );
      const page = (afterCursor?: string) =>
        executeContainerStoreRequest(
          { actorId, database, now },
          {
            method: "container.show",
            parameters: {
              containerId,
              limit: 100,
              ...(afterCursor === undefined ? {} : { afterCursor }),
            },
          },
        );
      const first = page();
      if (first.method !== "container.show")
        throw new Error("Unexpected page.");
      expect(first.projects).toHaveLength(100);
      expect(first.nextCursor).toBeDefined();
      expect(page(first.nextCursor)).toMatchObject({
        projects: [{ name: "Project" }],
      });
      const created = create(database, "command_insert", "102");
      expect(() => page(first.nextCursor)).toThrow();
      const second = page();
      if (second.method !== "container.show")
        throw new Error("Unexpected page.");
      run(database, rename(database, created.project.id));
      expect(() => page(second.nextCursor)).toThrow();
    }),
);

it.effect("rejects revision overflow without mutation", () =>
  withDatabase((database) => {
    const created = create(database);
    database.exec(
      "UPDATE projects SET revision = 9223372036854775807; UPDATE containers SET revision = 9223372036854775807",
    );
    expect(() =>
      preview(database, "command_overflow", "9223372036854775807"),
    ).toThrow();
    expect(() =>
      rename(database, created.project.id, {
        commandId: "command_overflow_rename",
        expectedRevision: "9223372036854775807",
      }),
    ).toThrow();
    expect(rows(database, "command_receipts")).toHaveLength(1);
    expect(rows(database, "project_metadata_previews")).toEqual([]);
  }),
);

it.effect("starts a created Project with its Home Page at revision 1", () =>
  withDatabase((database) => {
    const created = create(database);
    const pages = database
      .prepare(
        `SELECT p.page_id AS pageId, p.slug, a.revision, p.state FROM project_pages AS p
         JOIN aggregate_revisions AS a
           ON a.aggregate_type = 'project_page' AND a.aggregate_id = p.page_id
         WHERE p.project_id = ?`,
      )
      .all(created.project.id);
    expect(pages).toEqual([
      {
        pageId: created.project.id,
        revision: 1,
        slug: "home",
        state: "active",
      },
    ]);
    const revision = database
      .prepare(
        "SELECT operation, actor_json AS actor, snapshot_json AS snapshot FROM project_page_revisions",
      )
      .get();
    expect(revision?.operation).toBe("project.create");
    expect(JSON.parse(String(revision?.actor))).toEqual({
      principal: { id: "node", kind: "node" },
    });
    expect(JSON.parse(String(revision?.snapshot)).blocks).toHaveLength(6);
    expect(
      database
        .prepare(
          "SELECT revision FROM aggregate_revisions WHERE aggregate_type = 'project_page'",
        )
        .all(),
    ).toEqual([{ revision: 1 }]);
  }),
);
