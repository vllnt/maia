import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { readWorkspaceSnapshot } from "../../../session/storage/index.js";
import { makeMigratedTestDatabase } from "../../../testing/database/index.js";
import type { ProjectMetadataRequest } from "../../contract/index.js";
import { executeContainerStoreRequest } from "../store/index.js";
import { projectWorkspaceRequestDigest } from "../store/index.js";
import { listProjects, registerProject, showProject } from "../store/index.js";

import { executeProjectMetadataStoreRequest } from "./project-metadata-store.js";

const now = "2026-12-06T10:00:00.000Z";
const later = "2026-12-06T10:00:10.000Z";
const actorId = "actor_local_user";

const withDatabase = (test: (database: DatabaseSync) => void) =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      Effect.sync(() => makeMigratedTestDatabase(now)),
      (value) =>
        Effect.sync(() => {
          value.close();
        }),
    );
    yield* Effect.sync(() => {
      test(database);
    });
  }).pipe(Effect.scoped);

const registerInput = (commandId: string) => {
  const parameters = {
    commandId,
    expectedRevision: "0" as const,
    name: "Shop",
    rootPath: "/fixture",
  };
  return {
    actorId,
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
};

const run = (
  database: DatabaseSync,
  request: ProjectMetadataRequest,
  time = now,
) =>
  executeProjectMetadataStoreRequest({ actorId, database, now: time }, request);

/** Preview then confirm one verb, as `--yes` does. */
const change = (
  database: DatabaseSync,
  verb: "archive" | "restore",
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly projectId: string;
    readonly time?: string;
  },
) => {
  const { time = now, ...parameters } = input;
  const preview = run(
    database,
    { method: `project.${verb}.preview`, parameters },
    time,
  );
  if (
    preview.method !== "project.archive.preview" &&
    preview.method !== "project.restore.preview"
  )
    throw new Error("Unexpected preview.");
  const confirm = {
    method: `project.${verb}.confirm`,
    parameters: {
      ...parameters,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
    },
  } as const;
  return { confirm, preview, result: run(database, confirm, time) };
};

const insertSession = (
  database: DatabaseSync,
  workspaceId: string,
  state: string,
) =>
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
        runtime, profile, state, revision, created_at, updated_at, title)
      VALUES (?, ?, 1, 'pi', 'pi-rpc', ?, 1, ?, ?, 'Checkout fix')`,
    )
    .run(`session_${state.replace("-", "")}`, workspaceId, state, now, now);

it.effect(
  "archives a Project off every list, keeps it readable by ID and restores it under the same ID",
  () =>
    withDatabase((database) => {
      const registered = registerProject(database, registerInput("c1"), now);
      const projectId = registered.project.id;
      const containerId = `container_${projectId.slice(8)}`;
      insertSession(database, registered.workspace.id, "stopped");

      const archived = change(database, "archive", {
        commandId: "command_archive",
        expectedRevision: "1",
        projectId,
      });
      expect(archived.preview).toMatchObject({
        expectedRevision: "1",
        name: "Shop",
        projectId,
      });
      expect(archived.result).toMatchObject({
        delivery: "new",
        method: "project.archive.confirm",
        project: { archivedAt: now, id: projectId, revision: "2" },
        receipt: { method: "project.archive.confirm" },
      });
      expect(listProjects(database, { limit: 10 }).items).toEqual([]);
      expect(
        executeContainerStoreRequest(
          { actorId, database, now },
          { method: "container.show", parameters: { containerId, limit: 10 } },
        ),
      ).toMatchObject({ projects: [] });
      expect(showProject(database, projectId).project).toMatchObject({
        archivedAt: now,
        id: projectId,
      });
      expect(() =>
        readWorkspaceSnapshot(database, registered.workspace.id),
      ).toThrow(/The Project is archived/u);
      expect(() => registerProject(database, registerInput("c2"), now)).toThrow(
        `The repository belongs to the archived Project ${projectId}`,
      );

      expect(run(database, archived.confirm, later)).toMatchObject({
        delivery: "duplicate",
        project: { revision: "2" },
      });

      const restored = change(database, "restore", {
        commandId: "command_restore",
        expectedRevision: "2",
        projectId,
        time: later,
      });
      expect(restored.result).toMatchObject({
        delivery: "new",
        method: "project.restore.confirm",
        project: { id: projectId, revision: "3", updatedAt: later },
      });
      expect(
        restored.result.method === "project.restore.confirm" &&
          restored.result.project,
      ).not.toHaveProperty("archivedAt");
      expect(listProjects(database, { limit: 10 }).items).toMatchObject([
        { id: projectId, revision: "3" },
      ]);
      expect(
        readWorkspaceSnapshot(database, registered.workspace.id),
      ).toMatchObject({ projectId });
      expect(
        database
          .prepare(
            "SELECT event_type AS type FROM domain_events WHERE aggregate_id = ? ORDER BY global_sequence",
          )
          .all(projectId),
      ).toEqual([
        { type: "project.registered" },
        { type: "project.archived" },
        { type: "project.restored" },
      ]);
    }),
);

it.effect(
  "refuses to archive while a Session has not ended, naming it, and stops nothing",
  () =>
    withDatabase((database) => {
      const registered = registerProject(database, registerInput("c1"), now);
      insertSession(database, registered.workspace.id, "idle");
      insertSession(database, registered.workspace.id, "waiting-approval");
      const input = {
        commandId: "command_archive",
        expectedRevision: "1",
        projectId: registered.project.id,
      };
      expect(() =>
        run(database, { method: "project.archive.preview", parameters: input }),
      ).toThrow(
        'The Project has Sessions that have not ended: session_idle "Checkout fix", session_waitingapproval "Checkout fix". Stop each one (maia session stop), then archive the Project.',
      );
      expect(
        database.prepare("SELECT state FROM sessions ORDER BY sequence").all(),
      ).toEqual([{ state: "idle" }, { state: "waiting-approval" }]);
      expect(
        showProject(database, registered.project.id).project,
      ).not.toHaveProperty("archivedAt");
    }),
);

it.effect(
  "refuses a stale revision, a second archive, a restore of an active Project and a confirm whose Session started after the preview",
  () =>
    withDatabase((database) => {
      const registered = registerProject(database, registerInput("c1"), now);
      const projectId = registered.project.id;
      expect(() =>
        change(database, "archive", {
          commandId: "command_stale",
          expectedRevision: "2",
          projectId,
        }),
      ).toThrow(/no longer matches/u);
      expect(() =>
        change(database, "restore", {
          commandId: "command_restore",
          expectedRevision: "1",
          projectId,
        }),
      ).toThrow("The Project is not archived.");

      const preview = run(database, {
        method: "project.archive.preview",
        parameters: {
          commandId: "command_race",
          expectedRevision: "1",
          projectId,
        },
      });
      if (preview.method !== "project.archive.preview")
        throw new Error("Unexpected preview.");
      insertSession(database, registered.workspace.id, "running");
      expect(() =>
        run(database, {
          method: "project.archive.confirm",
          parameters: {
            commandId: "command_race",
            expectedRevision: "1",
            inputDigest: preview.inputDigest,
            projectId,
            proof: preview.proof,
          },
        }),
      ).toThrow(/session_running/u);
      database.prepare("UPDATE sessions SET state = 'stopped'").run();

      change(database, "archive", {
        commandId: "command_archive",
        expectedRevision: "1",
        projectId,
      });
      expect(() =>
        change(database, "archive", {
          commandId: "command_again",
          expectedRevision: "2",
          projectId,
        }),
      ).toThrow("The Project is already archived.");
    }),
);

it.effect(
  "names the first five live Sessions and counts the rest when it refuses an archive",
  () =>
    withDatabase((database) => {
      const registered = registerProject(database, registerInput("c1"), now);
      const insert = database.prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
          runtime, profile, state, revision, created_at, updated_at)
        VALUES (?, ?, 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
      );
      [1, 2, 3, 4, 5, 6, 7].forEach((index) => {
        insert.run(
          `session_${String(index)}`,
          registered.workspace.id,
          now,
          now,
        );
      });
      expect(() =>
        run(database, {
          method: "project.archive.preview",
          parameters: {
            commandId: "command_archive",
            expectedRevision: "1",
            projectId: registered.project.id,
          },
        }),
      ).toThrow(
        "The Project has Sessions that have not ended: session_1, session_2, session_3, session_4, session_5 and 2 more. Stop each one (maia session stop), then archive the Project.",
      );
    }),
);

it.effect(
  "keeps an archived Project archived through a rename, in its result, replay and row",
  () =>
    withDatabase((database) => {
      const registered = registerProject(database, registerInput("c1"), now);
      const projectId = registered.project.id;
      change(database, "archive", {
        commandId: "command_archive",
        expectedRevision: "1",
        projectId,
      });
      const parameters = {
        commandId: "command_rename",
        containerId: `container_${projectId.slice(8)}`,
        expectedRevision: "2",
        name: "Shop archive",
        projectId,
      };
      const preview = run(
        database,
        { method: "project.rename.preview", parameters },
        later,
      );
      if (preview.method !== "project.rename.preview")
        throw new Error("Unexpected preview.");
      const confirm = {
        method: "project.rename.confirm",
        parameters: {
          ...parameters,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
        },
      } as const;
      const renamed = run(database, confirm, later);
      expect(renamed).toMatchObject({
        delivery: "new",
        project: {
          archivedAt: now,
          name: "Shop archive",
          revision: "3",
          updatedAt: later,
        },
      });
      expect(run(database, confirm, later)).toEqual({
        ...renamed,
        delivery: "duplicate",
      });
      expect(showProject(database, projectId).project).toMatchObject({
        archivedAt: now,
        name: "Shop archive",
        revision: "3",
      });
    }),
);
