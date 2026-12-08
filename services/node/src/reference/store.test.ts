import { mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { afterAll, describe, expect } from "vitest";

import { seedSessionTestProject } from "../testing/database.js";
import { openPortLeaseDatabase } from "../testing/port-lease-database.js";

import { executeReferenceRequest } from "./application.js";
import { makeReferenceStore } from "./store.js";

const at = "2026-10-03T12:00:00.000Z";
const hex = (digit: string) => digit.repeat(32);
const ids = {
  build: `session_3fa9${hex("1").slice(4)}`,
  docs: `session_3fb0${hex("2").slice(4)}`,
  feature: `workspace_${hex("b")}`,
  main: `workspace_${hex("a")}`,
  other: `workspace_${hex("c")}`,
  otherProject: `project_${hex("e")}`,
  project: `project_${hex("d")}`,
  review: `session_77aa${hex("3").slice(4)}`,
};
const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-reference-")));
const repository = join(root, "app");
const featureCheckout = join(root, "app-feature");

afterAll(() => rm(root, { force: true, recursive: true }));

const run = (database: DatabaseSync, sql: string, ...values: string[]) =>
  database.prepare(sql).run(...values);

const seed = (): DatabaseSync => {
  const database = openPortLeaseDatabase();
  database.exec("PRAGMA foreign_keys = OFF");
  seedSessionTestProject(database, ids.project, { name: "maiaos" });
  seedSessionTestProject(database, ids.otherProject, { name: "Site" });
  run(
    database,
    `INSERT INTO repositories(repository_id, project_id, name, location_id,
       root_path, root_path_key, root_device, root_inode, git_common_directory,
       git_common_directory_key, git_common_device, git_common_inode, vcs,
       revision, created_at, updated_at)
     VALUES ('repository_1', ?, 'app', 'location_1', ?, ?, '1', '1', ?, ?, '1',
       '2', 'git', 1, ?, ?)`,
    ids.project,
    repository,
    repository,
    `${repository}/.git`,
    `${repository}/.git`,
    at,
    at,
  );
  [
    [ids.main, ids.project, "main"],
    [ids.feature, ids.project, "feature"],
    [ids.other, ids.otherProject, "main"],
  ].forEach(([id = "", project = "", name = ""]) =>
    run(
      database,
      `INSERT INTO workspaces(workspace_id, project_id, name, kind, state,
         revision, created_at, updated_at)
       VALUES (?, ?, ?, 'local-main', 'ready', 1, ?, ?)`,
      id,
      project,
      name,
      at,
      at,
    ),
  );
  run(
    database,
    `INSERT INTO checkout_folders(checkout_folder_id, workspace_id, repository_id,
       role, location_id, path, path_key, folder_mode, branch, base_revision,
       head_revision, dirty, ownership_kind, cleanup_policy, state, revision,
       created_at, updated_at)
     VALUES ('checkout_1', ?, 'repository_1', 'primary', 'location_2', ?, ?,
       'git-worktree', 'feature', ?, ?, 0, 'imported', 'unregister-only',
       'ready', 1, ?, ?)`,
    ids.feature,
    featureCheckout,
    featureCheckout,
    "a".repeat(40),
    "a".repeat(40),
    at,
    at,
  );
  [
    [ids.build, ids.main, "Fix the build"],
    [ids.docs, ids.main, "Fix the build"],
    [ids.review, ids.other, "Review"],
  ].forEach(([id = "", workspace = "", title = ""]) =>
    run(
      database,
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
         runtime, profile, state, revision, title, created_at, updated_at)
       VALUES (?, ?, 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, ?)`,
      id,
      workspace,
      title,
      at,
      at,
    ),
  );
  return database;
};

const select = (database: DatabaseSync, workspaceId: string) =>
  run(
    database,
    `INSERT OR REPLACE INTO active_workspace_context(singleton, workspace_id,
       updated_at) VALUES (1, ?, ?)`,
    workspaceId,
    at,
  );

const resolve = (
  database: DatabaseSync,
  parameters: Parameters<typeof executeReferenceRequest>[1]["parameters"],
) =>
  executeReferenceRequest(makeReferenceStore({ database }), {
    method: "reference.resolve",
    parameters,
  });

describe("reference.resolve", () => {
  it.effect("resolves an exact ID, a unique prefix and a unique name", () =>
    Effect.gen(function* () {
      const database = seed();
      const exact = yield* resolve(database, {
        kind: "session",
        reference: ids.review,
      });
      const prefix = yield* resolve(database, {
        kind: "session",
        reference: "77aa",
      });
      const tagged = yield* resolve(database, {
        kind: "session",
        reference: "session_3fa9",
      });
      const name = yield* resolve(database, {
        kind: "project",
        reference: "MAIAOS",
      });
      expect([exact, prefix, tagged, name]).toMatchObject([
        { id: ids.review, label: "Review", match: "id" },
        { id: ids.review, match: "prefix", projectId: ids.otherProject },
        { id: ids.build, match: "prefix" },
        { id: ids.project, label: "maiaos", match: "name" },
      ]);
    }),
  );

  it.effect(
    "lists candidates instead of guessing, and narrows by Project",
    () =>
      Effect.gen(function* () {
        const database = seed();
        const title = yield* resolve(database, {
          kind: "session",
          reference: "Fix the build",
        });
        const prefix = yield* resolve(database, {
          kind: "session",
          reference: "3fa",
        }).pipe(Effect.exit);
        const short = yield* resolve(database, {
          kind: "session",
          reference: "3fa",
        }).pipe(Effect.flip);
        const workspaces = yield* resolve(database, {
          kind: "workspace",
          reference: "main",
        });
        const scoped = yield* resolve(database, {
          kind: "workspace",
          projectId: ids.otherProject,
          reference: "main",
        });
        expect(title).toMatchObject({
          candidates: [
            { id: ids.build, label: "Fix the build" },
            { id: ids.docs, label: "Fix the build" },
          ],
          outcome: "ambiguous",
        });
        expect(Exit.isFailure(prefix)).toBe(true);
        expect([short.code, short.message]).toEqual([
          "resource_not_found",
          "No Session matches '3fa'.",
        ]);
        expect(workspaces).toMatchObject({ outcome: "ambiguous" });
        expect(scoped).toMatchObject({ id: ids.other, match: "name" });
      }),
  );

  it.effect(
    "maps a folder to its checkout's Workspace or its repository's Project",
    () =>
      Effect.gen(function* () {
        const database = seed();
        yield* Effect.promise(() =>
          mkdir(join(featureCheckout, "src"), { recursive: true }),
        );
        yield* Effect.promise(() =>
          mkdir(join(repository, "docs"), { recursive: true }),
        );
        symlinkSync(join(featureCheckout, "src"), join(root, "link"));
        const checkout = yield* resolve(database, {
          kind: "workspace",
          path: join(root, "link"),
        });
        const project = yield* resolve(database, {
          kind: "project",
          path: join(repository, "docs"),
        });
        const choice = yield* resolve(database, {
          kind: "workspace",
          path: join(repository, "docs"),
        });
        select(database, ids.main);
        const selected = yield* resolve(database, {
          kind: "workspace",
          path: join(repository, "docs"),
        });
        expect([checkout, project, choice, selected]).toMatchObject([
          { id: ids.feature, match: "path", projectId: ids.project },
          { id: ids.project, label: "maiaos", match: "path" },
          { candidates: [{ id: ids.main }, { id: ids.feature }] },
          { id: ids.main, match: "selection" },
        ]);
      }),
  );

  it.effect(
    "falls back to the selected Workspace, then fails naming no default",
    () =>
      Effect.gen(function* () {
        const database = seed();
        const none = yield* resolve(database, {
          kind: "project",
          path: tmpdir(),
        }).pipe(Effect.flip);
        select(database, ids.other);
        const project = yield* resolve(database, {
          kind: "project",
          path: tmpdir(),
        });
        const workspace = yield* resolve(database, { kind: "workspace" });
        expect([none.code, project, workspace]).toMatchObject([
          "resource_not_found",
          { id: ids.otherProject, label: "Site", match: "selection" },
          { id: ids.other, match: "selection", projectId: ids.otherProject },
        ]);
      }),
  );

  it.effect(
    "matches names with SQL metacharacters literally and caps the candidates at eight",
    () =>
      Effect.gen(function* () {
        const database = seed();
        const addProject = (id: string, name: string) => {
          seedSessionTestProject(database, id, { name });
        };
        addProject(`project_${hex("1")}`, "a%b_c");
        addProject(`project_${hex("2")}`, "aXbYc");
        Array.from({ length: 10 }, (_, index) => {
          addProject(`project_9${String(index)}${hex("0").slice(2)}`, "Same");
        });
        const literal = yield* resolve(database, {
          kind: "project",
          reference: "a%b_c",
        });
        const quote = yield* resolve(database, {
          kind: "project",
          reference: "' OR 1=1 --",
        }).pipe(Effect.flip);
        const many = yield* resolve(database, {
          kind: "project",
          reference: "same",
        });
        expect(literal).toMatchObject({ id: `project_${hex("1")}` });
        expect(quote.code).toBe("resource_not_found");
        expect(many).toMatchObject({ outcome: "ambiguous" });
        expect(many.outcome === "ambiguous" ? many.candidates.length : 0).toBe(
          8,
        );
      }),
  );

  it.effect(
    "counts a prefix and an exact name together, and tries letter case only when neither matches",
    () =>
      Effect.gen(function* () {
        const database = seed();
        seedSessionTestProject(database, `project_beef${hex("4").slice(4)}`, {
          name: "Other",
        });
        seedSessionTestProject(database, `project_${hex("5")}`, {
          name: "beef",
        });
        seedSessionTestProject(database, `project_${hex("6")}`, {
          name: "Notes",
        });
        seedSessionTestProject(database, `project_${hex("7")}`, {
          name: "notes",
        });
        const collision = yield* resolve(database, {
          kind: "project",
          reference: "beef",
        });
        const exactCase = yield* resolve(database, {
          kind: "project",
          reference: "notes",
        });
        const otherCase = yield* resolve(database, {
          kind: "project",
          reference: "NOTES",
        });
        expect(collision).toMatchObject({ outcome: "ambiguous" });
        expect(exactCase).toMatchObject({
          id: `project_${hex("7")}`,
          match: "name",
        });
        expect(otherCase).toMatchObject({ outcome: "ambiguous" });
      }),
  );

  it.effect("ignores a checkout that is not ready", () =>
    Effect.gen(function* () {
      const database = seed();
      run(
        database,
        "UPDATE checkout_folders SET state = 'removing' WHERE checkout_folder_id = 'checkout_1'",
      );
      yield* Effect.promise(() =>
        mkdir(join(featureCheckout, "lib"), { recursive: true }),
      );
      const folder = yield* resolve(database, {
        kind: "project",
        path: join(featureCheckout, "lib"),
      }).pipe(Effect.flip);
      expect(folder.code).toBe("resource_not_found");
    }),
  );

  it.effect(
    "maps a deleted folder below a registered checkout through its nearest existing ancestor",
    () =>
      Effect.gen(function* () {
        const database = seed();
        yield* Effect.promise(() =>
          mkdir(featureCheckout, { recursive: true }),
        );
        const gone = yield* resolve(database, {
          kind: "workspace",
          path: join(
            root,
            "link-to-feature-missing",
            "..",
            "app-feature",
            "deleted",
            "deeper",
          ),
        });
        expect(gone).toMatchObject({ id: ids.feature, match: "path" });
      }),
  );

  it.effect("ignores a checkout whose Workspace is not ready", () =>
    Effect.gen(function* () {
      const database = seed();
      run(
        database,
        "UPDATE workspaces SET state = 'removing' WHERE workspace_id = ?",
        ids.feature,
      );
      yield* Effect.promise(() => mkdir(featureCheckout, { recursive: true }));
      const folder = yield* resolve(database, {
        kind: "workspace",
        path: featureCheckout,
      }).pipe(Effect.flip);
      expect(folder.code).toBe("resource_not_found");
    }),
  );
});
