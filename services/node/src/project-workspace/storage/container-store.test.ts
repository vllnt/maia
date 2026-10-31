import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { projectRegisterResultSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import type { ContainerRequest } from "../contract/index.js";

import {
  CONTAINER_INDEX_PAGE_SQL,
  executeContainerStoreRequest,
} from "./container-store.js";
import { projectWorkspaceRequestDigest } from "./request-digest.js";
import { registerProject } from "./store.js";

it.effect(
  "legacy registration uses the shared container writer atomically without changing result or replay",
  () =>
    withDatabase((db) => {
      const parameters = {
        commandId: "command_register",
        expectedRevision: "0" as const,
        name: "Registered",
        rootPath: "/fixture",
      };
      const input = {
        actorId: actor,
        inspected: {
          branch: "main",
          dirty: false,
          gitCommonDirectory: "/fixture/.git",
          gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
          headRevision: "a".repeat(40),
          rootIdentity: { device: 1n, inode: 1n },
          rootPath: "/fixture",
        },
        parameters,
        requestDigest: projectWorkspaceRequestDigest({
          method: "project.register",
          parameters,
        }),
      };
      const first = registerProject(db, input, now);
      expect(projectRegisterResultSchema.parse(first)).toEqual(first);
      expect(first.project).not.toHaveProperty("containerId");
      expect(registerProject(db, input, later)).toEqual({
        ...first,
        delivery: "duplicate",
      });
      const containerId = `container_${first.project.id.slice(8)}`;
      expect(
        run(db, {
          method: "container.show",
          parameters: { containerId, limit: 1 },
        }),
      ).toMatchObject({
        container: { id: containerId, name: parameters.name, revision: "1" },
        projects: [
          { id: first.project.id, name: parameters.name, revision: "1" },
        ],
      });
      expect(db.prepare("SELECT * FROM containers").all()).toHaveLength(1);
      expect(db.prepare("SELECT * FROM command_receipts").all()).toHaveLength(
        1,
      );
      const other = { ...parameters, commandId: "command_conflict" };
      expect(() =>
        registerProject(
          db,
          {
            ...input,
            parameters: other,
            requestDigest: projectWorkspaceRequestDigest({
              method: "project.register",
              parameters: other,
            }),
          },
          now,
        ),
      ).toThrow();
      expect(db.prepare("SELECT * FROM containers").all()).toHaveLength(1);
    }),
);

const now = "2026-09-17T12:00:00.000Z";
const later = "2026-09-17T12:01:00.000Z";
const actor = "actor_local_user";
const withDatabase = (test: (db: DatabaseSync) => void) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(":memory:")),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    yield* Effect.sync(() => {
      configureDatabase(db);
      applyMigrations(db, LATEST_SCHEMA_VERSION, now);
      test(db);
    });
  }).pipe(Effect.scoped);
const run = (
  db: DatabaseSync,
  request: ContainerRequest,
  options: { readonly time?: string; readonly who?: string } = {},
) =>
  executeContainerStoreRequest(
    { actorId: options.who ?? actor, database: db, now: options.time ?? now },
    request,
  );
const createPreview = (
  db: DatabaseSync,
  commandId = "command_create",
  name = "Workspace",
) => {
  const result = run(db, {
    method: "container.create.preview",
    parameters: { commandId, name },
  });
  if (result.method !== "container.create.preview")
    throw new Error("Unexpected result.");
  return result;
};
const createRequest = (
  value: ReturnType<typeof createPreview>,
): Extract<ContainerRequest, { method: "container.create.confirm" }> => ({
  method: "container.create.confirm",
  parameters: {
    commandId: value.commandId,
    inputDigest: value.inputDigest,
    name: value.name,
    proof: value.proof,
  },
});
const renameRequest = (
  db: DatabaseSync,
  containerId: string,
  commandId = "command_rename",
) => {
  const result = run(db, {
    method: "container.rename.preview",
    parameters: {
      commandId,
      containerId,
      expectedRevision: "1",
      name: "Renamed",
    },
  });
  if (result.method !== "container.rename.preview")
    throw new Error("Unexpected result.");
  return {
    method: "container.rename.confirm",
    parameters: {
      commandId,
      containerId,
      expectedRevision: "1",
      inputDigest: result.inputDigest,
      name: result.name,
      proof: result.proof,
    },
  } as const;
};

it.effect(
  "preview cancellation has no aggregate, receipt or event; wrong, expired and cross-actor proofs fail closed",
  () =>
    withDatabase((db) => {
      const preview = createPreview(db);
      const request = createRequest(preview);
      expect(db.prepare("SELECT * FROM containers").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM command_receipts").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM domain_events").all()).toEqual([]);
      expect(() => run(db, request, { who: "actor_other" })).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, proof: "A".repeat(43) },
        }),
      ).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, name: "Changed" },
        }),
      ).toThrow();
      expect(() => run(db, request, { time: later })).toThrow();
      expect(db.prepare("SELECT * FROM containers").all()).toEqual([]);
    }),
);

it.effect(
  "confirmation is one-use, receipt replay survives expiry and later rename, conflicting command and actor fail",
  () =>
    withDatabase((db) => {
      const preview = createPreview(db);
      const request = createRequest(preview);
      const first = run(db, request);
      expect(first.method).toBe("container.create.confirm");
      const rename = renameRequest(db, preview.containerId);
      run(db, rename);
      expect(run(db, request, { time: later })).toEqual({
        ...first,
        delivery: "duplicate",
      });
      expect(db.prepare("SELECT * FROM container_previews").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM command_receipts").all()).toHaveLength(
        2,
      );
      expect(() =>
        run(db, request, { time: later, who: "actor_other" }),
      ).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, name: "Changed" },
        }),
      ).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, proof: "B".repeat(43) },
        }),
      ).toThrow();
      expect(run(db, rename, { time: later })).toMatchObject({
        container: { revision: "2" },
        delivery: "duplicate",
      });
    }),
);

it.effect(
  "competing rename confirms enforce CAS and do not consume the losing proof",
  () =>
    withDatabase((db) => {
      const preview = createPreview(db);
      run(db, createRequest(preview));
      const first = renameRequest(db, preview.containerId);
      const second = renameRequest(
        db,
        preview.containerId,
        "command_competing",
      );
      run(db, first);
      expect(() => run(db, second)).toThrow();
      expect(db.prepare("SELECT * FROM container_previews").all()).toHaveLength(
        1,
      );
      expect(db.prepare("SELECT * FROM command_receipts").all()).toHaveLength(
        2,
      );
    }),
);

it.effect(
  "bounded pages permit duplicate names and bind cursors to actor, operation, scope and current state",
  () =>
    withDatabase((db) => {
      const first = createPreview(db, "command_first");
      run(db, createRequest(first));
      const second = createPreview(db, "command_second");
      run(db, createRequest(second));
      const page = run(db, {
        method: "container.list",
        parameters: { limit: 1 },
      });
      if (page.method !== "container.list" || page.nextCursor === undefined)
        throw new Error("Missing cursor.");
      const next: ContainerRequest = {
        method: "container.list",
        parameters: { afterCursor: page.nextCursor, limit: 1 },
      };
      expect(run(db, next)).toMatchObject({
        items: [{ id: second.containerId }],
      });
      expect(() => run(db, next, { who: "actor_other" })).toThrow();
      expect(() =>
        run(db, {
          method: "container.show",
          parameters: {
            afterCursor: page.nextCursor,
            containerId: first.containerId,
            limit: 1,
          },
        }),
      ).toThrow();
      run(db, renameRequest(db, first.containerId));
      expect(() => run(db, next)).toThrow();
    }),
);

it.effect(
  "preview storage is globally bounded and expired proofs are reclaimed",
  () =>
    withDatabase((db) => {
      Array.from({ length: 256 }, (_, index) =>
        createPreview(db, `command_${String(index)}`),
      );
      expect(() => createPreview(db, "command_overflow")).toThrow();
      expect(db.prepare("SELECT * FROM container_previews").all()).toHaveLength(
        256,
      );
      run(
        db,
        {
          method: "container.create.preview",
          parameters: { commandId: "command_after_expiry", name: "Next" },
        },
        { time: later },
      );
      expect(db.prepare("SELECT * FROM container_previews").all()).toHaveLength(
        1,
      );
    }),
);

type IndexPage = Extract<
  ReturnType<typeof run>,
  { readonly method: "container.index.list" }
>;
/** Workspaces `container_<n>`, each with `projects(n)` Projects; even Projects have a repository. */
const seedIndex = (
  db: DatabaseSync,
  workspaces: number,
  projects: (workspace: number) => number = () => 1,
) => {
  const container = db.prepare(
    "INSERT INTO containers(container_id, name, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
  );
  const project = db.prepare(
    "INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id) VALUES (?, ?, 1, ?, ?, ?)",
  );
  const repository = db.prepare(
    `INSERT INTO repositories(repository_id, project_id, name, location_id, root_path, root_path_key,
    root_device, root_inode, git_common_directory, git_common_directory_key, git_common_device,
    git_common_inode, vcs, revision, created_at, updated_at)
    VALUES (?, ?, 'repo', ?, ?, ?, '1', ?, ?, ?, '2', ?, 'git', 1, ?, ?)`,
  );
  Array.from({ length: workspaces }, (_, index) => index + 1).forEach((w) => {
    container.run(`container_${String(w)}`, `Workspace ${String(w)}`, now, now);
    Array.from({ length: projects(w) }, (_, index) => index + 1).forEach(
      (p) => {
        const id = `project_${String(w)}_${String(p)}`;
        project.run(
          id,
          `Project ${String(w)}.${String(p)}`,
          now,
          now,
          `container_${String(w)}`,
        );
        if (p % 2 === 0)
          repository.run(
            `repo_${id}`,
            id,
            `location_${id}`,
            `/work/${id}`,
            `/work/${id}`,
            id,
            `/work/${id}/.git`,
            `/work/${id}/.git`,
            id,
            now,
            now,
          );
      },
    );
  });
};
const readIndex = (
  db: DatabaseSync,
  page: { readonly afterCursor?: string; readonly limit: number },
  who?: string,
): IndexPage => {
  const result = run(
    db,
    { method: "container.index.list", parameters: page },
    who === undefined ? {} : { who },
  );
  if (result.method !== "container.index.list")
    throw new TypeError(result.method);
  return result;
};
const readPages = (
  db: DatabaseSync,
  limit: number,
  pages: readonly IndexPage[] = [],
): readonly IndexPage[] => {
  const afterCursor = pages.at(-1)?.nextCursor;
  if (pages.length > 0 && afterCursor === undefined) return pages;
  return readPages(db, limit, [
    ...pages,
    readIndex(
      db,
      afterCursor === undefined ? { limit } : { afterCursor, limit },
    ),
  ]);
};
/** Every page of the index, merging a Workspace a page boundary cut. */
const readWholeIndex = (db: DatabaseSync, limit: number) => {
  const pages = readPages(db, limit);
  const merged = new Map<string, IndexPage["items"][number]>();
  pages
    .flatMap((page) => page.items)
    .forEach((entry) => {
      const known = merged.get(entry.container.id);
      merged.set(entry.container.id, {
        ...entry,
        projects: [...(known?.projects ?? []), ...entry.projects],
      });
    });
  return { merged, pages };
};

it.effect(
  "reads 500 Workspaces and their Projects in two indexed pages instead of one read each",
  () =>
    withDatabase((db) => {
      seedIndex(db, 502, (w) => [0, 3][w - 501] ?? 1);
      const { merged, pages } = readWholeIndex(db, 500);
      expect(pages).toHaveLength(2);
      expect(pages[0]?.items).toHaveLength(500);
      expect(pages[1]?.items.map((entry) => entry.container.id)).toEqual([
        "container_501",
        "container_502",
      ]);
      expect(merged.size).toBe(502);
      expect(
        [...merged.values()].every(
          (entry) => entry.projects.length === entry.projectCount,
        ),
      ).toBe(true);
      expect(merged.get("container_1")).toEqual({
        container: expect.objectContaining({
          id: "container_1",
          name: "Workspace 1",
          revision: "1",
          schemaVersion: "maia.container/v1",
        }),
        projectCount: 1,
        projects: [{ id: "project_1_1", name: "Project 1.1", revision: "1" }],
      });
      expect(merged.get("container_501")?.projects).toEqual([]);
      expect(merged.get("container_502")?.projects).toEqual([
        { id: "project_502_1", name: "Project 502.1", revision: "1" },
        {
          id: "project_502_2",
          name: "Project 502.2",
          path: "/work/project_502_2",
          revision: "1",
        },
        { id: "project_502_3", name: "Project 502.3", revision: "1" },
      ]);
    }),
);

it.effect(
  "continues a Workspace a page cut on the next page and counts an empty Workspace as one row",
  () =>
    withDatabase((db) => {
      seedIndex(db, 3, (w) => [0, 3, 0, 1][w] ?? 0);
      const first = readIndex(db, { limit: 2 });
      expect(
        first.items.map((entry) => [
          entry.container.id,
          entry.projectCount,
          entry.projects.map((project) => project.id),
        ]),
      ).toEqual([["container_1", 3, ["project_1_1", "project_1_2"]]]);
      const second = readIndex(db, {
        afterCursor: first.nextCursor ?? "",
        limit: 2,
      });
      expect(
        second.items.map((entry) => [
          entry.container.id,
          entry.projects.map((project) => project.id),
        ]),
      ).toEqual([
        ["container_1", ["project_1_3"]],
        ["container_2", []],
      ]);
      const third = readIndex(db, {
        afterCursor: second.nextCursor ?? "",
        limit: 2,
      });
      expect(third.items.map((entry) => entry.container.id)).toEqual([
        "container_3",
      ]);
      expect(third.nextCursor).toBeUndefined();
    }),
);

/** A page's rows: a Project, or a Workspace that groups none. */
const rowsOf = (items: IndexPage["items"]) =>
  items.reduce((rows, entry) => rows + Math.max(entry.projects.length, 1), 0);

it.effect(
  "never repeats a Workspace or a Project within a page, or a Project across pages, and holds each page to its limit",
  () =>
    withDatabase((db) => {
      const counts = [0, 3, 1, 5, 0, 2, 4];
      seedIndex(db, counts.length, (w) => counts[w - 1] ?? 0);
      const seeded = counts.flatMap((count, index) =>
        Array.from(
          { length: count },
          (_, project) => `project_${String(index + 1)}_${String(project + 1)}`,
        ),
      );
      [1, 2, 3, 5, 8, 500].forEach((limit) => {
        const { pages } = readWholeIndex(db, limit);
        pages.forEach((page) => {
          const workspaces = page.items.map((entry) => entry.container.id);
          const projects = page.items.flatMap((entry) =>
            entry.projects.map((project) => project.id),
          );
          expect(new Set(workspaces).size).toBe(workspaces.length);
          expect(new Set(projects).size).toBe(projects.length);
          expect(rowsOf(page.items)).toBeLessThanOrEqual(limit);
        });
        const all = pages.flatMap((page) =>
          page.items.flatMap((entry) =>
            entry.projects.map((project) => project.id),
          ),
        );
        expect(all).toEqual(seeded);
      });
    }),
);

const firstIndexCursor = (db: DatabaseSync) =>
  readIndex(db, { limit: 1 }).nextCursor ?? "";
const resign = (cursor: string, position: string) =>
  cursor.replace(/^cursor_\d+_\d+_/u, `cursor_${position}_`);

it.effect(
  "binds index cursors to the actor and refuses tampered or malformed ones",
  () =>
    withDatabase((db) => {
      seedIndex(db, 3, (w) => (w === 2 ? 2 : 1));
      const cursor = firstIndexCursor(db);
      expect(cursor).toMatch(/^cursor_1_1_[a-f0-9]{64}$/u);
      expect(
        readIndex(db, { afterCursor: cursor, limit: 1 }).items[0]?.container.id,
      ).toBe("container_2");
      expect(() =>
        readIndex(db, { afterCursor: cursor, limit: 1 }, "actor_other"),
      ).toThrow();
      [
        cursor.replace(/.$/u, (end) => (end === "0" ? "1" : "0")),
        resign(cursor, "2_0"),
        resign(cursor, "1_0"),
        resign(cursor, "1_x"),
        resign(cursor, "0_1"),
        resign(cursor, "1_01"),
        `${cursor}0`,
      ].forEach((afterCursor) => {
        expect(() => readIndex(db, { afterCursor, limit: 1 })).toThrow();
      });
    }),
);

it.effect(
  "refuses an index cursor after a Workspace, Project or repository changed",
  () =>
    withDatabase((db) => {
      seedIndex(db, 3);
      [
        "UPDATE projects SET name = 'Renamed', revision = 2 WHERE project_id = 'project_3_1'",
        "UPDATE containers SET name = 'Renamed', revision = 2 WHERE container_id = 'container_3'",
        `INSERT INTO repositories(repository_id, project_id, name, location_id, root_path, root_path_key,
          root_device, root_inode, git_common_directory, git_common_directory_key, git_common_device,
          git_common_inode, vcs, revision, created_at, updated_at)
          VALUES ('repo_new', 'project_3_1', 'repo', 'location_new', '/new', '/new', '1', 'new',
          '/new/.git', '/new/.git', '2', 'new', 'git', 1, '${now}', '${now}')`,
      ].forEach((change) => {
        const cursor = firstIndexCursor(db);
        db.prepare(change).run();
        expect(() =>
          readIndex(db, { afterCursor: cursor, limit: 1 }),
        ).toThrow();
      });
    }),
);

it.effect("plans an index page as range scans without a sort", () =>
  withDatabase((db) => {
    seedIndex(db, 10);
    db.exec("ANALYZE");
    const page = readIndex(db, { limit: 5 });
    expect(page.items).toHaveLength(5);
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${CONTAINER_INDEX_PAGE_SQL}`)
      .all(0, 0, 0, 6)
      .map((row) => String(row.detail));
    expect(plan.join("\n")).toContain("projects_container_sequence");
    expect(plan.join("\n")).not.toContain("TEMP B-TREE");
  }),
);
