import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import {
  listSessions,
  sessionCreateRequestDigest,
  showSession,
} from "../record/index.js";

import { createSession } from "./create.js";

const actorId = "actor_local_user";

describe("session creation", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  it("stores the start directory and keeps it in the command digest", () => {
    const base = {
      commandId: "command_session_cwd",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    expect(sessionCreateRequestDigest({ ...base, cwd: "a" })).not.toBe(
      sessionCreateRequestDigest({ ...base, cwd: "b" }),
    );
    expect(sessionCreateRequestDigest({ ...base, cwd: "a" })).not.toBe(
      sessionCreateRequestDigest(base),
    );
  });

  const createLabeled = (
    target: DatabaseSync,
    commandId: string,
    labels?: Record<string, string>,
  ) => {
    const parameters = {
      commandId,
      expectedRevision: "0",
      workspaceId: "workspace_01",
      ...(labels === undefined ? {} : { labels }),
    } as const;
    return createSession(
      target,
      {
        actorId,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
  };

  it("stores labels, lists them and keeps them in the command digest", () => {
    const base = {
      commandId: "command_session_labels",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    expect(
      sessionCreateRequestDigest({ ...base, labels: { owner: "ci-bot" } }),
    ).not.toBe(
      sessionCreateRequestDigest({ ...base, labels: { owner: "other-bot" } }),
    );
    expect(
      sessionCreateRequestDigest({
        ...base,
        labels: { lane: "a", owner: "ci-bot" },
      }),
    ).toBe(
      sessionCreateRequestDigest({
        ...base,
        labels: Object.fromEntries([
          ["owner", "ci-bot"],
          ["lane", "a"],
        ]),
      }),
    );
    const first = createLabeled(database, "command_label_1", {
      lane: "e1",
      owner: "ci-bot",
    });
    createLabeled(database, "command_label_2", { owner: "other-bot" });
    createLabeled(database, "command_label_3");
    expect(first.session.labels).toEqual({ lane: "e1", owner: "ci-bot" });
    expect(showSession(database, first.session.id).session.labels).toEqual({
      lane: "e1",
      owner: "ci-bot",
    });
    expect(listSessions(database, {}).items.map((item) => item.labels)).toEqual(
      [{ lane: "e1", owner: "ci-bot" }, { owner: "other-bot" }, undefined],
    );
  });

  it("returns the labels after a Node restart", () => {
    const root = mkdtempSync(join(tmpdir(), "maia-session-labels-"));
    const path = join(root, "maia.sqlite");
    try {
      const open = (): DatabaseSync => {
        const file = new DatabaseSync(path);
        configureDatabase(file);
        applyMigrations(file, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
        return file;
      };
      const first = open();
      seedSessionTestWorkspace(first, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
      const created = createLabeled(first, "command_label_restart", {
        owner: "ci-bot",
      });
      first.close();
      const second = open();
      expect(showSession(second, created.session.id).session.labels).toEqual({
        owner: "ci-bot",
      });
      expect(listSessions(second, {}).items.map((item) => item.labels)).toEqual(
        [{ owner: "ci-bot" }],
      );
      second.close();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("atomically creates, replays, lists, and shows an idle session", () => {
    const parameters = {
      commandId: "command_session_01",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    };

    const created = createSession(database, input, sessionTestRecordedAt);
    database
      .prepare("UPDATE workspaces SET state = 'failed', revision = 3")
      .run();
    const duplicate = createSession(database, input, sessionTestRecordedAt);

    expect(created).toMatchObject({
      delivery: "new",
      method: "session.create",
      session: {
        projectId: "project_01",
        revision: "1",
        state: "idle",
        workspaceId: "workspace_01",
        workspaceRevision: "2",
      },
    });
    expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
    expect(
      listSessions(database, {
        afterCursor: "0",
        limit: 10,
        projectId: "project_01",
      }).items,
    ).toMatchObject([created.session]);
    expect(showSession(database, created.session.id).session).toMatchObject(
      created.session,
    );
    expect(
      database.prepare("SELECT count(*) AS value FROM sessions").get(),
    ).toEqual({ value: 1 });
    expect(
      database
        .prepare(
          "SELECT session_id AS sessionId, workspace_id AS workspaceId FROM session_mailboxes",
        )
        .get(),
    ).toEqual({
      sessionId: created.session.id,
      workspaceId: created.session.workspaceId,
    });
  });

  /** A child created under a parent on another Node, with the children the claim names there. */
  const delegatedUnder =
    (children: { readonly live: number; readonly total: number }) =>
    (index: number) => {
      const parameters = {
        commandId: `command_child_${String(index)}`,
        expectedRevision: "0",
        workspaceId: "workspace_01",
      } as const;
      return createSession(
        database,
        {
          actorId,
          delegation: {
            boundHostAuthority: false,
            claim: {
              children,
              depth: 0,
              role: "worker",
              sessionId: "session_parent_elsewhere",
            },
            parentSessionId: "session_parent_elsewhere",
          },
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      );
    };

  it("counts a delegated parent's children in the create transaction, whatever the claim says", () => {
    // A claim read before the other children existed, as a race between two confirmations leaves it.
    const delegated = delegatedUnder({ live: 0, total: 0 });
    [1, 2, 3, 4].forEach(delegated);

    expect(() => delegated(5)).toThrow(
      expect.objectContaining({ code: "spawn_concurrency_exceeded" }),
    );
    expect(
      database
        .prepare(
          "SELECT count(*) AS children, min(depth) AS low, max(depth) AS high FROM session_delegations",
        )
        .get(),
    ).toEqual({ children: 4, high: 1, low: 1 });
    expect(
      database.prepare("SELECT count(*) AS value FROM sessions").get(),
    ).toEqual({ value: 4 });
    expect(
      database
        .prepare(
          "SELECT count(*) AS value FROM command_receipts WHERE command_id = 'command_child_5'",
        )
        .get(),
    ).toEqual({ value: 0 });
  });

  it("adds a delegated parent's children here to the ones its claim names on other Nodes, in the create transaction", () => {
    // Two confirmations that each read 2 live children on another Node before either created its child.
    const delegated = delegatedUnder({ live: 2, total: 2 });
    [1, 2].forEach(delegated);

    expect(() => delegated(3)).toThrow(
      expect.objectContaining({ code: "spawn_concurrency_exceeded" }),
    );
    expect(
      database
        .prepare("SELECT count(*) AS value FROM session_delegations")
        .get(),
    ).toEqual({ value: 2 });
  });
});
