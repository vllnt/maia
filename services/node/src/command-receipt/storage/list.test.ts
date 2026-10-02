import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors.js";
import { commitCommand } from "../../storage/journal/journal.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  readPragmaNumber,
  schemaTagForVersion,
} from "../../storage/schema/migrations.js";

import { receiptListItemFromPersisted } from "./codec.js";
import {
  listPersistedReceipts,
  RECEIPT_LIST_SELECTED_COLUMNS,
  receiptListInternals,
} from "./list.js";

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const openDatabase = (version = LATEST_SCHEMA_VERSION): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, "2026-08-15T00:00:00.000Z");
  return database;
};

const insertReceipt = (
  database: DatabaseSync,
  input: {
    readonly actorId?: string;
    readonly commandId: string;
    readonly createdAt: string;
    readonly method?: string;
    readonly resultJson?: string;
    readonly targetId?: string;
    readonly targetType?: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    )
    .run(
      input.commandId,
      `receipt_${input.commandId}`,
      input.method ?? "project.register",
      digest(input.commandId),
      input.resultJson ?? `{"secret":"${input.commandId}"}`,
      input.createdAt,
      input.actorId ?? "actor_local_user",
      input.targetType ?? "project",
      input.targetId ?? `project_${input.commandId}`,
    );
};

const planDetails = (
  database: DatabaseSync,
  input: Parameters<typeof listPersistedReceipts>[1],
): readonly string[] => {
  const query = receiptListInternals.parseReceiptListQuery(database, input);
  const statement = receiptListInternals.buildReceiptListStatement(query);
  return database
    .prepare(`EXPLAIN QUERY PLAN ${statement.sql}`)
    .all(...statement.params)
    .map((row) => {
      const record = row as Record<string, unknown>;
      return String(record.detail ?? Object.values(record).at(-1) ?? "");
    });
};

const expectListError = (
  database: DatabaseSync,
  input: unknown,
  code: NodeRuntimeError["code"],
): void => {
  try {
    listPersistedReceipts(
      database,
      input as Parameters<typeof listPersistedReceipts>[1],
    );
    throw new Error(`expected ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(NodeRuntimeError);
    expect((error as NodeRuntimeError).code).toBe(code);
  }
};

const expectIndexedPlan = (
  database: DatabaseSync,
  input: Parameters<typeof listPersistedReceipts>[1],
): readonly string[] => {
  const details = planDetails(database, input);
  const tableSteps = details.filter((detail) =>
    detail.includes("command_receipts"),
  );
  expect(tableSteps.length).toBeGreaterThan(0);
  expect(
    tableSteps.every(
      (detail) =>
        /USING (?:COVERING )?INDEX command_receipts_/u.test(detail) &&
        !/^SCAN command_receipts$/u.test(detail),
    ),
  ).toBe(true);
  return details;
};

describe("receipt list storage", () => {
  it("does not select or expose result_json on the list path", () => {
    expect(RECEIPT_LIST_SELECTED_COLUMNS).not.toContain("result_json");
    expect(RECEIPT_LIST_SELECTED_COLUMNS).not.toContain("request_digest");
    const row = {
      actorId: "actor_local_user",
      commandId: "command_codec",
      createdAt: "2026-08-15T12:00:00.000Z",
      method: "project.register",
      receiptId: "receipt_codec",
      targetId: "project_codec",
      targetType: "project",
    };
    expect(receiptListItemFromPersisted(row)).toEqual({
      commandId: "command_codec",
      createdAt: "2026-08-15T12:00:00.000Z",
      method: "project.register",
      receiptId: "receipt_codec",
      state: "succeeded",
      target: { id: "project_codec", type: "project" },
    });
    expect(receiptListItemFromPersisted(row)).not.toHaveProperty("result");
    expect(receiptListItemFromPersisted(row)).not.toHaveProperty("resultJson");
    expect(
      receiptListItemFromPersisted({
        ...row,
        method: "project.create",
      }).method,
    ).toBe("project.create");
  });

  it("advances a populated schema-v9 store to indexed schema v10", () => {
    const database = openDatabase(9);
    insertReceipt(database, {
      commandId: "command_legacy_list",
      createdAt: "2026-08-14T00:00:00.000Z",
      resultJson: '{"legacy":true,"payload":"do-not-list"}',
    });
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(9);
    applyMigrations(database, 10, "2026-08-15T01:00:00.000Z");
    expect(readPragmaNumber(database, "PRAGMA user_version")).toBe(10);
    expect(
      database
        .prepare("SELECT value FROM storage_metadata WHERE key = 'schema_tag'")
        .get(),
    ).toEqual({ value: schemaTagForVersion(10) });
    const indexes = database
      .prepare(
        `SELECT name FROM sqlite_schema
         WHERE type = 'index' AND name LIKE 'command_receipts_%'
         ORDER BY name`,
      )
      .all();
    expect(indexes).toEqual([
      { name: "command_receipts_actor_method_recent" },
      { name: "command_receipts_actor_recent" },
      { name: "command_receipts_method_recent" },
      { name: "command_receipts_recent" },
    ]);
    const page = listPersistedReceipts(database, { limit: 8 });
    expect(page).toEqual({
      items: [
        {
          commandId: "command_legacy_list",
          createdAt: "2026-08-14T00:00:00.000Z",
          method: "project.register",
          receiptId: "receipt_command_legacy_list",
          state: "succeeded",
          target: { id: "project_command_legacy_list", type: "project" },
        },
      ],
      method: "receipt.list",
    });
    expect(JSON.stringify(page)).not.toContain("do-not-list");
    expect(JSON.stringify(page)).not.toContain("result_json");
    database.close();
  });

  it("pages newest-first with deterministic equal-timestamp ordering", () => {
    const database = openDatabase();
    insertReceipt(database, {
      commandId: "command_older",
      createdAt: "2026-08-15T10:00:00.000Z",
    });
    insertReceipt(database, {
      commandId: "command_equal_a",
      createdAt: "2026-08-15T12:00:00.000Z",
    });
    insertReceipt(database, {
      commandId: "command_equal_b",
      createdAt: "2026-08-15T12:00:00.000Z",
    });
    insertReceipt(database, {
      commandId: "command_newest",
      createdAt: "2026-08-15T13:00:00.000Z",
    });
    const first = listPersistedReceipts(database, { limit: 2 });
    expect(first.method).toBe("receipt.list");
    expect(first.items.map((item) => item.commandId)).toEqual([
      "command_newest",
      "command_equal_b",
    ]);
    expect(first.nextCursor).toBe("command_equal_b");
    const second = listPersistedReceipts(database, {
      afterCursor: first.nextCursor,
      limit: 2,
    });
    expect(second.items.map((item) => item.commandId)).toEqual([
      "command_equal_a",
      "command_older",
    ]);
    expect(second.nextCursor).toBeUndefined();
    expect(
      listPersistedReceipts(database, {
        afterCursor: first.nextCursor,
        limit: 2,
      }),
    ).toEqual(second);
    database.close();
  });

  it("applies exact actor, method, and inclusive time filters", () => {
    const database = openDatabase();
    insertReceipt(database, {
      actorId: "actor_local_user",
      commandId: "command_project_early",
      createdAt: "2026-08-15T10:00:00.000Z",
      method: "project.register",
    });
    insertReceipt(database, {
      actorId: "actor_local_user",
      commandId: "command_run_mid",
      createdAt: "2026-08-15T11:00:00.000Z",
      method: "run.create",
    });
    insertReceipt(database, {
      actorId: "actor_other_user",
      commandId: "command_project_other",
      createdAt: "2026-08-15T11:30:00.000Z",
      method: "project.register",
    });
    insertReceipt(database, {
      actorId: "actor_local_user",
      commandId: "command_project_late",
      createdAt: "2026-08-15T12:00:00.000Z",
      method: "project.register",
    });
    expect(
      listPersistedReceipts(database, {
        actor: "actor_other_user",
        limit: 8,
      }).items.map((item) => item.commandId),
    ).toEqual(["command_project_other"]);
    expect(
      listPersistedReceipts(database, {
        limit: 8,
        method: "run.create",
      }).items.map((item) => item.commandId),
    ).toEqual(["command_run_mid"]);
    expect(
      listPersistedReceipts(database, {
        limit: 8,
        since: "2026-08-15T11:00:00.000Z",
        until: "2026-08-15T12:00:00.000Z",
      }).items.map((item) => item.commandId),
    ).toEqual([
      "command_project_late",
      "command_project_other",
      "command_run_mid",
    ]);
    expect(
      listPersistedReceipts(database, {
        actor: "actor_local_user",
        limit: 8,
        method: "project.register",
        since: "2026-08-15T10:00:00.000Z",
        until: "2026-08-15T11:00:00.000Z",
      }).items.map((item) => item.commandId),
    ).toEqual(["command_project_early"]);
    expect(
      listPersistedReceipts(database, { limit: 8, method: "turn.send" }),
    ).toEqual({
      items: [],
      method: "receipt.list",
    });
    database.close();
  });

  it("fails closed on missing, deleted, and invalid cursor input", () => {
    const database = openDatabase();
    insertReceipt(database, {
      commandId: "command_valid",
      createdAt: "2026-08-15T12:00:00.000Z",
    });
    expectListError(
      database,
      { afterCursor: "cursor_missing", limit: 8 },
      "resource_not_found",
    );
    expectListError(
      database,
      { afterCursor: "not a cursor", limit: 8 },
      "storage_failed",
    );
    database
      .prepare("DELETE FROM command_receipts WHERE command_id = ?")
      .run("command_valid");
    expectListError(
      database,
      { afterCursor: "command_valid", limit: 8 },
      "resource_not_found",
    );
    database.close();
  });

  it("fails closed on corrupt persisted cursor and list rows", () => {
    const database = openDatabase();
    insertReceipt(database, {
      commandId: "command_valid",
      createdAt: "2026-08-15T12:00:00.000Z",
    });
    insertReceipt(database, {
      commandId: "command_corrupt_time",
      createdAt: "2026-08-15T13:00:00.000Z",
    });
    database
      .prepare(
        "UPDATE command_receipts SET created_at = ? WHERE command_id = ?",
      )
      .run("not-a-recorded-at", "command_corrupt_time");
    expectListError(
      database,
      { afterCursor: "command_corrupt_time", limit: 8 },
      "storage_corrupt",
    );
    expectListError(database, { limit: 8 }, "storage_corrupt");
    database
      .prepare(
        "UPDATE command_receipts SET created_at = ? WHERE command_id = ?",
      )
      .run("2026-08-15T13:00:00.000Z", "command_corrupt_time");
    database
      .prepare("DELETE FROM command_receipts WHERE command_id = ?")
      .run("command_corrupt_time");
    database
      .prepare("UPDATE command_receipts SET method = ? WHERE command_id = ?")
      .run("bad method", "command_valid");
    expectListError(database, { limit: 8 }, "storage_corrupt");
    database
      .prepare("UPDATE command_receipts SET method = ? WHERE command_id = ?")
      .run("project.register", "command_valid");
    database
      .prepare(
        "UPDATE command_receipts SET target_type = ? WHERE command_id = ?",
      )
      .run("", "command_valid");
    expectListError(database, { limit: 8 }, "storage_corrupt");
    database.close();
  });

  it("fails closed on defensive invalid query input", () => {
    const database = openDatabase();
    insertReceipt(database, {
      commandId: "command_valid",
      createdAt: "2026-08-15T12:00:00.000Z",
    });
    const rejects = (input: unknown): void => {
      expectListError(database, input, "storage_failed");
    };
    rejects({ afterCursor: "r1.%%%%", limit: 8 });
    rejects({ actor: "run.*", limit: 8 });
    rejects({ actor: "", limit: 8 });
    rejects({ limit: 8, method: "*" });
    rejects({ limit: 8, method: "run.*" });
    rejects({ limit: 8, method: "run." });
    rejects({ limit: 8, method: "foo.bar" });
    rejects({ limit: 8, method: "node.status" });
    rejects({
      limit: 8,
      since: "2026-08-15T13:00:00.000Z",
      until: "2026-08-15T12:00:00.000Z",
    });
    rejects({ limit: 0 });
    rejects({ limit: 33 });
    rejects({ limit: 1.5 });
    rejects({ extra: true, limit: 8 });
    rejects({ limit: 8, since: "yesterday" });
    expect(listPersistedReceipts(database, { limit: 8 }).items).toHaveLength(1);
    database.close();
  });

  it("keeps a cursor as a keyset position under a tighter filter", () => {
    const database = openDatabase();
    insertReceipt(database, {
      commandId: "command_project_early",
      createdAt: "2026-08-15T10:00:00.000Z",
      method: "project.register",
    });
    insertReceipt(database, {
      commandId: "command_run_mid",
      createdAt: "2026-08-15T11:00:00.000Z",
      method: "run.create",
    });
    insertReceipt(database, {
      commandId: "command_project_late",
      createdAt: "2026-08-15T12:00:00.000Z",
      method: "project.register",
    });
    const unfiltered = listPersistedReceipts(database, { limit: 1 });
    expect(unfiltered.items.map((item) => item.commandId)).toEqual([
      "command_project_late",
    ]);
    const filteredFromUnfilteredCursor = listPersistedReceipts(database, {
      afterCursor: unfiltered.nextCursor,
      limit: 8,
      method: "run.create",
    });
    expect(
      filteredFromUnfilteredCursor.items.map((item) => item.commandId),
    ).toEqual(["command_run_mid"]);
    const filteredFirst = listPersistedReceipts(database, {
      limit: 1,
      method: "project.register",
    });
    expect(filteredFirst.items.map((item) => item.commandId)).toEqual([
      "command_project_late",
    ]);
    const filteredSecond = listPersistedReceipts(database, {
      afterCursor: filteredFirst.nextCursor,
      limit: 8,
      method: "project.register",
    });
    expect(filteredSecond.items.map((item) => item.commandId)).toEqual([
      "command_project_early",
    ]);
    database
      .prepare("DELETE FROM command_receipts WHERE command_id = ?")
      .run(filteredFirst.nextCursor ?? "");
    expectListError(
      database,
      {
        afterCursor: filteredFirst.nextCursor,
        limit: 8,
        method: "project.register",
      },
      "resource_not_found",
    );
    database.close();
  });

  it("uses covering recent indexes instead of an unbounded table scan", () => {
    const database = openDatabase();
    Array.from({ length: 240 }, (_, index) => {
      const padded = String(index).padStart(3, "0");
      insertReceipt(database, {
        actorId: index % 5 === 0 ? "actor_other_user" : "actor_local_user",
        commandId: `command_plan_${padded}`,
        createdAt: `2026-08-15T12:${String(index % 60).padStart(2, "0")}:${String(
          index % 60,
        ).padStart(2, "0")}.000Z`,
        method: index % 3 === 0 ? "run.create" : "project.register",
      });
    });
    expectIndexedPlan(database, { limit: 8 });
    expectIndexedPlan(database, { actor: "actor_local_user", limit: 8 });
    expectIndexedPlan(database, { limit: 8, method: "run.create" });
    expectIndexedPlan(database, {
      actor: "actor_local_user",
      limit: 8,
      method: "project.register",
    });
    expectIndexedPlan(database, {
      afterCursor: "command_plan_200",
      limit: 8,
      since: "2026-08-15T12:00:00.000Z",
      until: "2026-08-15T12:59:59.000Z",
    });
    expectIndexedPlan(database, {
      actor: "actor_other_user",
      afterCursor: "command_plan_200",
      limit: 8,
      method: "run.create",
      since: "2026-08-15T12:00:00.000Z",
      until: "2026-08-15T12:59:59.000Z",
    });
    expectIndexedPlan(database, {
      limit: 8,
      since: "2026-08-15T12:00:00.000Z",
    });
    expectIndexedPlan(database, {
      limit: 8,
      until: "2026-08-15T12:59:59.000Z",
    });
    expectIndexedPlan(database, {
      actor: "actor_local_user",
      afterCursor: "command_plan_200",
      limit: 8,
    });
    expectIndexedPlan(database, {
      afterCursor: "command_plan_200",
      limit: 8,
      method: "run.create",
    });
    expectIndexedPlan(database, {
      actor: "actor_local_user",
      limit: 8,
      since: "2026-08-15T12:00:00.000Z",
    });
    expectIndexedPlan(database, {
      limit: 8,
      method: "project.register",
      until: "2026-08-15T12:59:59.000Z",
    });
    expectIndexedPlan(database, {
      afterCursor: "command_plan_200",
      limit: 8,
      since: "2026-08-15T12:00:00.000Z",
    });
    expectIndexedPlan(database, {
      afterCursor: "command_plan_200",
      limit: 8,
      until: "2026-08-15T12:59:59.000Z",
    });
    database.close();
  });

  it("does not parse result_json when listing journal-committed receipts", () => {
    const database = openDatabase();
    const recordedAt = "2026-08-15T12:00:00.000Z";
    const committed = commitCommand(
      database,
      {
        actorId: "actor_local_user",
        aggregateId: "project_journal",
        aggregateType: "project",
        commandId: "command_journal",
        eventPayloadJson: '{"name":"listed"}',
        eventType: "project.created",
        expectedRevision: 0n,
        method: "project.register",
        requestDigest: digest("project.register:listed"),
        resultJson: '{"id":"project_journal","secret":"not-for-list"}',
        targetId: "project_journal",
        targetType: "project",
      },
      recordedAt,
    );
    const page = listPersistedReceipts(database, { limit: 8 });
    expect(page).toEqual({
      items: [
        {
          commandId: "command_journal",
          createdAt: recordedAt,
          method: "project.register",
          receiptId: committed.receiptId,
          state: "succeeded",
          target: { id: "project_journal", type: "project" },
        },
      ],
      method: "receipt.list",
    });
    expect(JSON.stringify(page)).not.toContain("not-for-list");
    expect(committed.resultJson).toContain("not-for-list");
    database.close();
  });
});
