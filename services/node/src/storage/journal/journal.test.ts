import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import {
  findEventKind,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  NODE_API_OBSERVATION_QUEUE_BYTES,
  NODE_API_OBSERVATION_QUEUE_RECORDS,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../schema/index.js";

import {
  appendFollowUpEventWithMutation,
  commitCommandWithMutation,
  commitCommandWithReceiptMutation,
  listEvents,
  listObservationRecords,
  readEventJournalSnapshot,
} from "./journal.js";
import { MAX_SIGNED_SQLITE_INTEGER } from "./sqlite-integer.js";

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const makeSaturatedJournalDatabase = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2026-08-12T00:00:00.000Z");
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES ('terminal', 'terminal_saturated', ?)`,
    )
    .run(MAX_SIGNED_SQLITE_INTEGER);
  return database;
};

const saturatedCommand = (commandId: string) => ({
  actorId: "actor_local_user",
  aggregateId: "terminal_saturated",
  aggregateType: "terminal",
  commandId,
  eventPayloadJson: "{}",
  eventType: "terminal.test.recorded",
  expectedRevision: MAX_SIGNED_SQLITE_INTEGER,
  method: "terminal.test",
  requestDigest: digest(commandId),
  resultJson: "{}",
  targetId: "terminal_saturated",
  targetType: "terminal",
});

const expectNoCommandWrites = (
  database: DatabaseSync,
  commandId: string,
): void => {
  expect(
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(commandId),
  ).toBeUndefined();
  expect(
    database
      .prepare("SELECT 1 FROM domain_events WHERE command_id = ?")
      .get(commandId),
  ).toBeUndefined();
};

describe("journal signed SQLite revision admission", () => {
  it("rolls back receipt mutation when the aggregate revision is exhausted", () => {
    const database = makeSaturatedJournalDatabase();
    let mutated = false;

    expect(() =>
      commitCommandWithReceiptMutation({
        database,
        input: saturatedCommand("command_saturated"),
        mutateAfterReceipt: () => {
          mutated = true;
        },
        receiptId: "receipt_saturated",
        recordedAt: "2026-08-12T00:00:00.000Z",
      }),
    ).toThrow(/exhausted SQLite's signed integer range/u);

    expect(mutated).toBe(false);
    expectNoCommandWrites(database, "command_saturated");
    const statement = database.prepare(
      `SELECT revision FROM aggregate_revisions
       WHERE aggregate_type = 'terminal' AND aggregate_id = 'terminal_saturated'`,
    );
    statement.setReadBigInts(true);
    expect((statement.get() as { readonly revision: bigint }).revision).toBe(
      MAX_SIGNED_SQLITE_INTEGER,
    );
    database.close();
  });

  it("does not enter an ordinary mutation before checked revision admission", () => {
    const database = makeSaturatedJournalDatabase();
    let mutated = false;
    const commandId = "command_ordinary_saturated";
    expect(() =>
      commitCommandWithMutation({
        database,
        input: saturatedCommand(commandId),
        mutate: () => {
          mutated = true;
        },
        recordedAt: "2026-08-12T00:00:00.000Z",
      }),
    ).toThrow(/exhausted SQLite's signed integer range/u);
    expect(mutated).toBe(false);
    expectNoCommandWrites(database, commandId);
    database.close();
  });

  it("does not enter a follow-up mutation before checked revision admission", () => {
    const database = makeSaturatedJournalDatabase();
    let mutated = false;
    const commandId = "command_follow_up_saturated";
    expect(() =>
      appendFollowUpEventWithMutation({
        database,
        event: {
          aggregateId: "terminal_saturated",
          aggregateType: "terminal",
          commandId,
          eventPayloadJson: "{}",
          eventType: "terminal.test.follow-up",
          expectedRevision: MAX_SIGNED_SQLITE_INTEGER,
        },
        mutate: () => {
          mutated = true;
        },
        recordedAt: "2026-08-12T00:00:00.000Z",
      }),
    ).toThrow(/exhausted SQLite's signed integer range/u);
    expect(mutated).toBe(false);
    expectNoCommandWrites(database, commandId);
    database.close();
  });
});

const followUpNested = (
  database: DatabaseSync,
  input: { readonly expectedRevision: bigint; readonly mutate: () => void },
) =>
  appendFollowUpEventWithMutation({
    database,
    event: {
      aggregateId: "terminal_nested",
      aggregateType: "terminal",
      commandId: "command_nested",
      eventPayloadJson: "{}",
      eventType: "terminal.test.follow-up",
      expectedRevision: input.expectedRevision,
    },
    mutate: input.mutate,
    recordedAt: "2026-08-12T00:00:00.000Z",
  });

const rowsFor = (database: DatabaseSync, sql: string) =>
  database.prepare(sql).all();

describe("journal follow-up events inside an open transaction", () => {
  it("joins the caller's transaction and undoes only its own failed writes", () => {
    const database = new DatabaseSync(":memory:");
    let mutations = 0;
    const countMutation = () => {
      mutations += 1;
    };
    configureDatabase(database);
    applyMigrations(
      database,
      LATEST_SCHEMA_VERSION,
      "2026-08-12T00:00:00.000Z",
    );
    commitCommandWithMutation({
      database,
      input: {
        ...saturatedCommand("command_nested"),
        aggregateId: "terminal_nested",
        expectedRevision: 0n,
        targetId: "terminal_nested",
      },
      mutate: countMutation,
      recordedAt: "2026-08-12T00:00:00.000Z",
    });
    database.exec("BEGIN IMMEDIATE");
    expect(
      followUpNested(database, { expectedRevision: 1n, mutate: countMutation })
        .aggregateRevision,
    ).toBe("2");
    expect(mutations).toBe(2);
    expect(() =>
      followUpNested(database, {
        expectedRevision: 2n,
        mutate: () => {
          database.exec(
            "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES ('terminal', 'terminal_marker', 1)",
          );
          throw new Error("mutation failed");
        },
      }),
    ).toThrow("mutation failed");
    expect(database.isTransaction).toBe(true);
    expect(
      rowsFor(
        database,
        "SELECT 1 FROM aggregate_revisions WHERE aggregate_id = 'terminal_marker'",
      ),
    ).toEqual([]);
    const events =
      "SELECT 1 FROM domain_events WHERE aggregate_id = 'terminal_nested'";
    expect(rowsFor(database, events)).toHaveLength(2);
    database.exec("ROLLBACK");
    expect(rowsFor(database, events)).toHaveLength(1);
    database.close();
  });
});

const recordedAt = "2026-09-04T00:00:00.000Z";
const databaseFixture = Effect.acquireRelease(
  Effect.sync(() => new DatabaseSync(":memory:")),
  (database) =>
    Effect.sync(() => {
      database.close();
    }),
).pipe(
  Effect.tap((database) =>
    Effect.sync(() => {
      applyMigrations(database, LATEST_SCHEMA_VERSION, recordedAt);
      database
        .prepare(
          `INSERT INTO command_receipts(
            command_id, receipt_id, method, request_digest, result_json,
            event_cursor, created_at, actor_id, target_type, target_id
          ) VALUES ('command_seed', 'receipt_seed', 'session.update', ?, '{}', 0, ?,
            'actor_local', 'session', 'session_one')`,
        )
        .run("0".repeat(64), recordedAt);
    }),
  ),
);

const seedEvents = (database: DatabaseSync, count: number) =>
  Effect.sync(() => {
    const statement = database.prepare(
      `INSERT INTO domain_events(
        global_sequence, aggregate_type, aggregate_id, aggregate_sequence,
        event_type, payload_json, recorded_at, command_id
      ) VALUES (?, 'session', 'session_one', ?, 'session.updated', ?, ?, 'command_seed')`,
    );
    const payload = JSON.stringify({ private: "x".repeat(65_522) });
    expect(Buffer.byteLength(payload)).toBe(65_536);
    Array.from({ length: count }, (_, index) => BigInt(index + 1)).forEach(
      (sequence) => {
        statement.run(sequence, sequence, payload, recordedAt);
      },
    );
  });

const denyPrivateReads = (database: DatabaseSync) =>
  Effect.sync(() => {
    database.setAuthorizer((action, table, column) =>
      action === constants.SQLITE_READ &&
      table === "domain_events" &&
      (column === "payload_json" || column === "command_id")
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK,
    );
  });

describe("observation journal bounds", () => {
  it("preserves requested order, duplicate and missing identities, and bigint revisions", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          database
            .prepare(
              `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
            VALUES ('session', 'shared', ?), ('project', 'shared', 2)`,
            )
            .run(MAX_SIGNED_SQLITE_INTEGER);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          const project = { aggregateId: "shared", aggregateType: "project" };
          const missing = Array.from({ length: 10 }, (_, index) => ({
            aggregateId: `missing_${String(index)}`,
            aggregateType: "session",
          }));
          const requested = [
            project,
            ...missing,
            { aggregateId: "shared", aggregateType: "session" },
            project,
          ];
          expect(readEventJournalSnapshot(database, requested)).toEqual({
            aggregates: [
              { ...project, revision: "2" },
              ...missing.map((identity) => ({ ...identity, revision: "0" })),
              {
                aggregateId: "shared",
                aggregateType: "session",
                revision: MAX_SIGNED_SQLITE_INTEGER.toString(),
              },
              { ...project, revision: "2" },
            ],
            eventCursor: "0",
            oldestAvailableEventCursor: "0",
          });
          expect(database.isTransaction).toBe(false);
        });
      }).pipe(Effect.scoped),
    ));

  it("reads empty and retained-prefix bounds without selecting private data", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          expect(readEventJournalSnapshot(database, [])).toEqual({
            aggregates: [],
            eventCursor: "0",
            oldestAvailableEventCursor: "0",
          });
        });
        yield* seedEvents(database, 5);
        yield* Effect.sync(() => {
          expect(readEventJournalSnapshot(database, [])).toMatchObject({
            eventCursor: "5",
            oldestAvailableEventCursor: "1",
          });
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
            .run(3n);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          expect(readEventJournalSnapshot(database, [])).toEqual({
            aggregates: [],
            eventCursor: "5",
            oldestAvailableEventCursor: "4",
          });
        });
      }).pipe(Effect.scoped),
    ));
});

describe("observation journal metadata pages", () => {
  it("fences each page against retained extrema, including empty results", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 5);
        yield* Effect.sync(() => {
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
            .run(3n);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          expect(() =>
            listObservationRecords(database, { afterCursor: "2", limit: 2 }),
          ).toThrow(/resubscribe without a cursor/u);
          expect(
            listObservationRecords(database, {
              afterCursor: "3",
              limit: 2,
            }).map((row) => row.eventCursor),
          ).toEqual(["4", "5"]);
          expect(
            listObservationRecords(database, { afterCursor: "5", limit: 2 }),
          ).toEqual([]);
          expect(() =>
            listObservationRecords(database, { afterCursor: "6", limit: 2 }),
          ).toThrow(/no longer covers/u);
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence > ?")
            .run(0n);
          expect(() =>
            listObservationRecords(database, { afterCursor: "5", limit: 2 }),
          ).toThrow(/no longer covers/u);
          // Without a durable floor, a fully pruned journal still looks like an empty origin.
          expect(
            listObservationRecords(database, { afterCursor: "0", limit: 2 }),
          ).toEqual([]);
        });
      }).pipe(Effect.scoped),
    ));

  it("reads bounds and records inside an existing transaction without owning that transaction", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 3);
        yield* Effect.sync(() => {
          database.exec("BEGIN");
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence <= ?")
            .run(2n);
          expect(() =>
            listObservationRecords(database, { afterCursor: "0", limit: 3 }),
          ).toThrow(/no longer covers/u);
          expect(database.isTransaction).toBe(true);
          database.exec("ROLLBACK");
          expect(
            listObservationRecords(database, {
              afterCursor: "0",
              limit: 3,
            }).map((row) => row.eventCursor),
          ).toEqual(["1", "2", "3"]);
        });
      }).pipe(Effect.scoped),
    ));

  it("does not misrepresent an interior hole as a retained-prefix floor", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 3);
        yield* Effect.sync(() => {
          database
            .prepare("DELETE FROM domain_events WHERE global_sequence = ?")
            .run(2n);
        });
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          // Extrema cannot distinguish allocation gaps from deleted interior records.
          expect(
            listObservationRecords(database, {
              afterCursor: "0",
              limit: 3,
            }).map((row) => row.eventCursor),
          ).toEqual(["1", "3"]);
          expect(readEventJournalSnapshot(database, [])).toMatchObject({
            eventCursor: "3",
            oldestAvailableEventCursor: "1",
          });
        });
      }).pipe(Effect.scoped),
    ));
  it("never selects private payload or command columns and bounds the retained page", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, MAX_NODE_API_OBSERVATION_BATCH_RECORDS + 1);
        yield* denyPrivateReads(database);
        yield* Effect.sync(() => {
          expect(() =>
            listEvents(database, { afterCursor: "0", limit: 1 }),
          ).toThrow(/prohibited/u);
          const records = listObservationRecords(database, {
            afterCursor: "0",
            limit: MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
          });
          expect(records).toHaveLength(MAX_NODE_API_OBSERVATION_BATCH_RECORDS);
          expect(records.length).toBeLessThanOrEqual(
            NODE_API_OBSERVATION_QUEUE_RECORDS,
          );
          expect(Buffer.byteLength(JSON.stringify(records))).toBeLessThan(
            NODE_API_OBSERVATION_QUEUE_BYTES,
          );
          expect(records[0]).toEqual({
            aggregateId: "session_one",
            aggregateRevision: "1",
            aggregateType: "session",
            eventCursor: "1",
            eventType: "session.updated",
            recordedAt,
            schemaVersion: "maia.node-observation/v1",
          });
          expect(JSON.stringify(records)).not.toContain("private");
          expect(JSON.stringify(records)).not.toContain("command_");
        });
      }).pipe(Effect.scoped),
    ));

  it("pages strictly after the cursor without changing the full journal reader", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* seedEvents(database, 3);
        yield* Effect.sync(() => {
          const page = listObservationRecords(database, {
            afterCursor: "1",
            limit: 1,
          });
          expect(page.map((record) => record.eventCursor)).toEqual(["2"]);
          expect(
            listObservationRecords(database, {
              afterCursor: "2",
              limit: 2,
            }).map((record) => record.eventCursor),
          ).toEqual(["3"]);
          expect(
            listObservationRecords(database, { afterCursor: "3", limit: 1 }),
          ).toEqual([]);
          const full = listEvents(database, { afterCursor: "1", limit: 1 });
          expect(full[0]?.commandId).toBe("command_seed");
          expect(full[0]?.payloadJson).toContain("private");
        });
      }).pipe(Effect.scoped),
    ));

  it("preserves bigint cursor and revision identity beyond Number precision", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          database
            .prepare(
              `INSERT INTO domain_events(
                global_sequence, aggregate_type, aggregate_id, aggregate_sequence,
                event_type, payload_json, recorded_at, command_id
              ) VALUES (?, 'session', 'session_one', ?, 'session.updated', '{}', ?, 'command_seed')`,
            )
            .run(
              MAX_SIGNED_SQLITE_INTEGER,
              MAX_SIGNED_SQLITE_INTEGER,
              recordedAt,
            );
          expect(() =>
            listObservationRecords(database, {
              afterCursor: (MAX_SIGNED_SQLITE_INTEGER - 2n).toString(),
              limit: 1,
            }),
          ).toThrow(/no longer covers/u);
          const records = listObservationRecords(database, {
            afterCursor: (MAX_SIGNED_SQLITE_INTEGER - 1n).toString(),
            limit: 1,
          });
          expect(records[0]).toMatchObject({
            aggregateRevision: MAX_SIGNED_SQLITE_INTEGER.toString(),
            eventCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
          });
          expect(readEventJournalSnapshot(database, [])).toEqual({
            aggregates: [],
            eventCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
            oldestAvailableEventCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
          });
          expect(
            listObservationRecords(database, {
              afterCursor: MAX_SIGNED_SQLITE_INTEGER.toString(),
              limit: 1,
            }),
          ).toEqual([]);
        });
      }).pipe(Effect.scoped),
    ));

  it.each([
    { afterCursor: "0", limit: 0 },
    { afterCursor: "0", limit: MAX_NODE_API_OBSERVATION_BATCH_RECORDS + 1 },
    { afterCursor: "0", limit: 1.5 },
    { afterCursor: "0", limit: Number.NaN },
    { afterCursor: "01", limit: 1 },
    { afterCursor: "-1", limit: 1 },
  ])("rejects an invalid cursor or limit: $afterCursor / $limit", (input) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const database = yield* databaseFixture;
        yield* Effect.sync(() => {
          expect(() => listObservationRecords(database, input)).toThrow(
            /invalid/u,
          );
        });
      }).pipe(Effect.scoped),
    ),
  );
});

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const skippedDirectories = new Set(["migrations", "schema", "testing"]);
const segment = String.raw`(?:[a-z][a-z0-9_-]*|\$\{[^}]*\})`;
const literalPattern = new RegExp(
  `["'\`](${segment}(?:\\.${segment})*)["'\`]`,
  "gu",
);
const comparisonPattern = /(?:===|!==)\s*["'`][^"'`]*["'`]/gu;
const eventTokenPattern =
  /\b(eventType|event_type|EVENT_TYPES?|BOOTSTRAP_EVENT_TYPE)\b/gu;
const sqlInsertStart =
  /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+["`[]?domain_events["`\]]?\s*\(/giu;
const sqlTokenPattern = /'(?:[^']|'')*'|"[^"]*"|[(),]|[^'"(),]+/gu;
/** Event types that a table or switch names without an `eventType` token. */
const indirectEmitters: readonly (readonly [string, RegExp])[] = [
  ["routine/confirm.ts", /event:\s*"([^"]+)"/gu],
  ["session/turn/storage/interrupt.ts", /"(turn\.interrupt\.[a-z-]+)"/gu],
];

const settlements = ["succeeded", "failed", "outcome_unknown"];
const worktreeKinds = ["create", "import", "remove"];
const worktreeSettlements = [...settlements, "cleanup_unknown"];
const terminalMethods = [
  "terminal.create",
  "terminal.controller.request",
  "terminal.controller.acquire",
  "terminal.controller.release",
  "terminal.input.write",
  "terminal.session.resize",
  "terminal.session.signal",
  "terminal.session.close",
];
/**
 * Every event type a computed template can produce, read from the unions the
 * emitting code types its holes with. A template missing here fails the
 * parity test, so a new or changed template needs its values named.
 */
const computedFamilies: ReadonlyMap<string, readonly string[]> = new Map([
  ["${}.recorded", terminalMethods.map((method) => `${method}.recorded`)],
  ["execution.command.${}", settlements.map((s) => `execution.command.${s}`)],
  [
    "execution.file.read.${}",
    settlements.map((s) => `execution.file.read.${s}`),
  ],
  [
    "execution.worktree.${}.${}",
    worktreeKinds.flatMap((kind) =>
      worktreeSettlements.map((s) => `execution.worktree.${kind}.${s}`),
    ),
  ],
  [
    "execution.worktree.${}.dispatching",
    worktreeKinds.map((kind) => `execution.worktree.${kind}.dispatching`),
  ],
  [
    "execution.worktree.${}.prepared",
    worktreeKinds.map((kind) => `execution.worktree.${kind}.prepared`),
  ],
  [
    "execution.worktree.checkpoint.${}",
    settlements.map((s) => `execution.worktree.checkpoint.${s}`),
  ],
  ["port.lease.${}", ["port.lease.expired", "port.lease.released"]],
  [
    "remote_node.${}",
    [
      "registered",
      "installing",
      "ready",
      "install_failed",
      "removing",
      "removed",
      "remove_failed",
    ].map((state) => `remote_node.${state}`),
  ],
]);

const sourceFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return skippedDirectories.has(entry.name) ? [] : sourceFiles(path);
    }
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });

/** The text a token governs: its statement, or its whole table for a constant. */
const governedText = (text: string, token: RegExpMatchArray): string => {
  const start = (token.index ?? 0) + token[0].length;
  const rest = text.slice(start, start + 600);
  const constant = /^[A-Z_]+$/u.test(token[1] ?? "");
  const end = rest.search(constant ? /\n[)\]}]/u : /,\s*\n|;/u);
  return (end < 0 ? rest.slice(0, 250) : rest.slice(0, end)).replaceAll(
    comparisonPattern,
    "",
  );
};

type Emitted = {
  /** Event types written as literals. */
  readonly kinds: readonly string[];
  /** Computed event types, with each `${...}` hole written as `${}`. */
  readonly templates: readonly string[];
  /** Inserts whose event type this scanner cannot read: the test fails. */
  readonly violations: readonly string[];
};

type SqlList = {
  readonly current: string;
  readonly depth: number;
  readonly done: boolean;
  readonly end: number;
  readonly items: readonly string[];
};

/** Splits the parenthesized SQL list at `open` at its top-level commas. */
const readSqlList = (text: string, open: number): SqlList =>
  [...text.slice(open).matchAll(sqlTokenPattern)].reduce<SqlList>(
    (state, token) => {
      const piece = token[0];
      const end = state.end + piece.length;
      if (state.done) return state;
      if (piece === "(") {
        return state.depth === 0
          ? { ...state, depth: 1, end }
          : {
              ...state,
              current: state.current + piece,
              depth: state.depth + 1,
              end,
            };
      }
      if (piece === ")") {
        return state.depth === 1
          ? {
              ...state,
              done: true,
              end,
              items: [...state.items, state.current.trim()],
            }
          : {
              ...state,
              current: state.current + piece,
              depth: state.depth - 1,
              end,
            };
      }
      return piece === "," && state.depth === 1
        ? {
            ...state,
            current: "",
            end,
            items: [...state.items, state.current.trim()],
          }
        : { ...state, current: state.current + piece, end };
    },
    { current: "", depth: 0, done: false, end: open, items: [] },
  );

const unquoteIdentifier = (name: string): string =>
  name.replaceAll(/["`[\]]/gu, "").toLowerCase();

type SqlInsert = {
  readonly end: number;
  readonly kind?: string;
  readonly start: number;
  readonly violation?: string;
};

/**
 * Reads the `event_type` column of one `INSERT INTO domain_events`. It accepts a
 * string literal or a bound parameter (whose value the token scan finds) and
 * fails closed on anything else. EV0b routes every producer through the typed
 * append path and deletes this scanner.
 */
const readInsert = (
  path: string,
  text: string,
  match: RegExpMatchArray,
): SqlInsert => {
  const start = match.index ?? 0;
  const line = text.slice(0, start).split("\n").length;
  const columns = readSqlList(text, start + match[0].length - 1);
  const values = /^\s*VALUES\s*(?=\()/iu.exec(text.slice(columns.end));
  const list =
    values === null
      ? undefined
      : readSqlList(text, columns.end + values[0].length);
  const expression =
    list?.items[columns.items.map(unquoteIdentifier).indexOf("event_type")] ??
    "";
  const literal = /^'([^']*)'$/u.exec(expression)?.[1];
  const readable =
    list?.done === true &&
    columns.done &&
    (literal !== undefined || /^(?:\?|[:@$]\w+)$/u.test(expression));
  return {
    end: list?.end ?? columns.end,
    ...(literal === undefined ? {} : { kind: literal }),
    start,
    ...(readable
      ? {}
      : {
          violation: `${path}:${String(line)}: event_type is not a literal or a bound parameter`,
        }),
  };
};

/** What one source file writes to `domain_events`, found without running it. */
const emittedBy = (path: string, text: string): Emitted => {
  const inserts = [...text.matchAll(sqlInsertStart)].map((match) =>
    readInsert(path, text, match),
  );
  const tokenText = inserts.reduceRight(
    (rest, insert) => rest.slice(0, insert.start) + rest.slice(insert.end),
    text,
  );
  const found = [
    ...[...tokenText.matchAll(eventTokenPattern)].flatMap((token) =>
      [...governedText(tokenText, token).matchAll(literalPattern)].map(
        (match) => match[1] ?? "",
      ),
    ),
    ...inserts.flatMap((insert) => insert.kind ?? []),
    ...indirectEmitters
      .filter(([file]) => file === path)
      .flatMap(([, pattern]) =>
        [...text.matchAll(pattern)].map((match) => match[1] ?? ""),
      ),
  ].map((name) => name.replaceAll(/\$\{[^}]*\}/gu, "${}"));
  const unique = [...new Set(found)];
  return {
    kinds: unique.filter((name) => !name.includes("${") && name.includes(".")),
    templates: unique.filter((name) => name.includes("${")),
    violations: inserts.flatMap((insert) => insert.violation ?? []),
  };
};

/** The computed event types a registry cannot account for. */
const unaccountedTemplates = (
  templates: readonly string[],
  isRegistered: (kind: string) => boolean,
): readonly string[] =>
  templates.flatMap((template) => {
    const values = computedFamilies.get(template);
    return values === undefined
      ? [template]
      : values.filter((kind) => !isRegistered(kind));
  });

const isRegistered = (kind: string): boolean =>
  findEventKind(kind) !== undefined;

const snippet = (text: string): Emitted => emittedBy("fixture.ts", text);

describe("event kind registry parity", () => {
  const emitted = sourceFiles(sourceRoot).map((file) =>
    emittedBy(relative(sourceRoot, file), readFileSync(file, "utf8")),
  );
  const kinds = new Set(emitted.flatMap((entry) => entry.kinds));
  const templates = new Set(emitted.flatMap((entry) => entry.templates));

  it("finds the emit sites it is meant to guard", () => {
    expect(kinds.size).toBeGreaterThan(60);
    expect(kinds.has("session.stopped")).toBe(true);
    expect(kinds.has("terminal.mutation.outcome-unknown")).toBe(true);
    expect(templates.has("remote_node.${}")).toBe(true);
  });

  it("reads every insert into the journal", () => {
    expect(emitted.flatMap((entry) => entry.violations)).toEqual([]);
  });

  it("registers every literal event type the Node writes", () => {
    expect([...kinds].filter((kind) => !isRegistered(kind))).toEqual([]);
  });

  it("names and registers every value of each computed event type", () => {
    expect(unaccountedTemplates([...templates], isRegistered)).toEqual([]);
  });

  it("flags a literal event type that is not registered", () => {
    const { kinds: found } = snippet('{ eventType: "session.invented" }');
    expect(found.filter((kind) => !isRegistered(kind))).toEqual([
      "session.invented",
    ]);
  });

  it("flags a direct SQL insert of an unregistered event type", () => {
    const { kinds: found } = snippet(
      `INSERT INTO domain_events(aggregate_type, event_type)
       VALUES ('terminal', 'terminal.mutation.invented')`,
    );
    expect(found).toEqual(["terminal.mutation.invented"]);
  });

  it.each([
    [
      "a spaced multiline insert",
      `INSERT INTO domain_events (
         aggregate_type, aggregate_id, event_type, payload_json
       ) VALUES (
         'terminal', 'terminal.one', 'terminal.mutation.invented', ?
       )`,
    ],
    [
      "a quoted column",
      `INSERT INTO domain_events("event_type") VALUES ('new.kind')`,
    ],
    [
      "a comma inside an earlier literal",
      `INSERT INTO domain_events(aggregate_id, event_type)
       VALUES ('a,b', 'new.kind')`,
    ],
    [
      "INSERT OR IGNORE and a quoted table",
      `INSERT OR IGNORE INTO "domain_events"(event_type) VALUES ('new.kind')`,
    ],
  ])("flags an unregistered event type in %s", (_name, sql) => {
    const { kinds: found } = snippet(sql);
    expect(found.filter((kind) => !isRegistered(kind))).toHaveLength(1);
  });

  it.each([
    [
      "a concatenated event type",
      `INSERT INTO domain_events(event_type) VALUES ('new.' || 'kind')`,
    ],
    [
      "a function event type",
      `INSERT INTO domain_events(event_type) VALUES (lower('X.Y'))`,
    ],
    [
      "an insert without VALUES",
      `INSERT INTO domain_events(event_type) SELECT 'a.b'`,
    ],
  ])("fails closed on %s", (_name, sql) => {
    expect(snippet(sql).violations).toHaveLength(1);
  });

  it("does not take a dotted aggregate id for an event type", () => {
    const { kinds: found } = snippet(
      `INSERT INTO domain_events(aggregate_type, aggregate_id, event_type)
       VALUES ('terminal', 'terminal.one', ?)`,
    );
    expect(found).toEqual([]);
  });

  it("flags a computed event type with an unknown shape", () => {
    const { templates: found } = snippet(
      "{ eventType: `remote_node.${next.state}.extra` }",
    );
    expect(unaccountedTemplates(found, isRegistered)).toEqual([
      "remote_node.${}.extra",
    ]);
  });

  it("flags a computed value that the registry dropped", () => {
    const { templates: found } = snippet(
      "{ eventType: `remote_node.${next.state}` }",
    );
    expect(
      unaccountedTemplates(found, (kind) => kind !== "remote_node.ready"),
    ).toEqual(["remote_node.ready"]);
  });
});
