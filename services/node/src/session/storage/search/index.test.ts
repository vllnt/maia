import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { SessionSearchParameters } from "@maiaos/protocol";
import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { configureDatabase } from "../../../storage/schema/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";

import { searchSessions } from "./index.js";

// Printed for `pnpm metrics`; the bounds are generous ceilings and the catalog holds the budget.
const sqlNull = Option.getOrNull(Option.none());
const SESSIONS = 200;
const TURNS = 5000;
const WARM_REPEATS = 20;
const COLD_OPENS = 30;
const WARM_P95_CEILING_MILLISECONDS = 250;
const COLD_P95_CEILING_MILLISECONDS = 500;

/** Words a conversation repeats, so a query on one of them matches thousands of turns. */
const COMMON_WORDS = [
  "build",
  "deploy",
  "node",
  "test",
  "fix",
  "review",
  "rollout",
  "staging",
  "release",
  "branch",
  "merge",
  "error",
  "config",
  "logs",
  "the",
  "and",
  "please",
  "with",
  "after",
  "before",
] as const;
const RARE_WORDS = 600;

/** A repeatable pseudo-random sequence, so every run seeds the same text. */
const sequenceFrom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
};

const wordsOf = (next: () => number, count: number): string =>
  Array.from({ length: count }, () =>
    next() < 0.55
      ? (COMMON_WORDS[Math.floor(next() * COMMON_WORDS.length)] ?? "build")
      : `term${String(Math.floor(next() * RARE_WORDS)).padStart(4, "0")}`,
  ).join(" ");

const at = (index: number): string =>
  new Date(Date.parse(sessionTestRecordedAt) + index * 1000).toISOString();

/** 200 Sessions and 5,000 completed turns, in one transaction. */
const seed = (database: DatabaseSync): void => {
  const next = sequenceFrom(20_261_204);
  database.exec("BEGIN");
  const insertSession = database.prepare(
    `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile,
       state, revision, created_at, updated_at, title)
     VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, ?)`,
  );
  const insertReceipt = database.prepare(
    `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
       result_json, event_cursor, created_at, actor_id, target_type, target_id)
     VALUES (?, ?, 'test.command', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
  );
  const insertTurn = database.prepare(
    `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
       runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
     VALUES (?, ?, ?, 'completed', ?, ?, ?, 1, 1, ?, ?)`,
  );
  Array.from({ length: SESSIONS }, (_, index) => index).forEach((index) => {
    const stamp = at(index);
    insertSession.run(
      `session_${String(index).padStart(4, "0")}`,
      stamp,
      stamp,
      index % 10 === 0 ? sqlNull : wordsOf(next, 4),
    );
  });
  Array.from({ length: TURNS }, (_, index) => index).forEach((index) => {
    const stamp = at(SESSIONS + index);
    const id = String(index).padStart(5, "0");
    const session = `session_${String(index % SESSIONS).padStart(4, "0")}`;
    insertReceipt.run(`command_${id}`, `receipt_${id}`, stamp, session);
    insertTurn.run(
      `turn_${id}`,
      session,
      `command_${id}`,
      wordsOf(next, 14),
      `runtime_${id}`,
      wordsOf(next, 60),
      stamp,
      stamp,
    );
  });
  database.exec("COMMIT");
};

const QUERIES: readonly SessionSearchParameters[] = [
  { query: "build" },
  { query: "rollout staging" },
  { query: "term0042" },
  { query: "deploy the nod" },
  { query: "term0007 term0100 error" },
  { query: "zzzunmatched" },
  { limit: 50, query: "node" },
];

const percentile = (samples: readonly number[], fraction: number): number =>
  samples.toSorted((left, right) => left - right)[
    Math.ceil(fraction * samples.length) - 1
  ] ?? Number.NaN;

const timed = (run: () => void): number => {
  const started = performance.now();
  run();
  return performance.now() - started;
};

/** Page bytes of the two search indexes, from the page count of each. */
const indexBytes = (database: DatabaseSync): number => {
  const row = database
    .prepare(
      `SELECT sum(pgsize) AS bytes FROM dbstat
        WHERE name LIKE 'session\\_title\\_index%' ESCAPE '\\'
           OR name LIKE 'session\\_turn\\_index%' ESCAPE '\\'`,
    )
    .get();
  return Number(row?.bytes);
};

const contentBytes = (database: DatabaseSync): number => {
  const row = database
    .prepare(
      `SELECT sum(length(input_text) + length(response_text)) AS bytes FROM session_turns`,
    )
    .get();
  return Number(row?.bytes);
};

describe("Session search speed", () => {
  it.runIf(process.env.MAIA_NODE_RUN_SESSION_SEARCH_BENCHMARK === "1")(
    "searches 5,000 turns over 200 Sessions on a file database",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "maia-search-bench-"));
      const path = join(directory, "node.sqlite");
      try {
        const writer = makeMigratedTestDatabaseFile(
          path,
          sessionTestRecordedAt,
        );
        seedSessionTestWorkspace(writer, {
          projectId: "project_01",
          revision: 2n,
          workspaceId: "workspace_01",
        });
        seed(writer);
        writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        const index = indexBytes(writer);
        const content = contentBytes(writer);
        writer.close();

        // Cold: a connection that opened the file a moment ago runs its first search.
        const cold = Array.from({ length: COLD_OPENS }, (_, opened) => {
          const database = new DatabaseSync(path);
          configureDatabase(database);
          const query = QUERIES[opened % QUERIES.length] ?? { query: "build" };
          const elapsed = timed(() => {
            searchSessions(database, query);
          });
          database.close();
          return elapsed;
        });

        // Warm: the same connection repeats every query.
        const database = new DatabaseSync(path);
        configureDatabase(database);
        const hits = QUERIES.map(
          (query) => searchSessions(database, query).items.length,
        );
        const warm = Array.from({ length: WARM_REPEATS }, () =>
          QUERIES.map((query) =>
            timed(() => {
              searchSessions(database, query);
            }),
          ),
        ).flat();
        // The second page of the widest query, from the cursor the first returned.
        const first = searchSessions(database, { limit: 50, query: "node" });
        const afterCursor = first.nextCursor;
        if (afterCursor === undefined)
          throw new Error("The widest query fits one page.");
        const paged = Array.from({ length: WARM_REPEATS }, () =>
          timed(() => {
            searchSessions(database, { afterCursor, limit: 50, query: "node" });
          }),
        );
        database.close();

        process.stdout.write(
          `${JSON.stringify({
            coldP50Ms: percentile(cold, 0.5),
            coldP95Ms: percentile(cold, 0.95),
            contentBytes: content,
            indexBytes: index,
            pageP95Ms: percentile(paged, 0.95),
            sessions: SESSIONS,
            turns: TURNS,
            warmP50Ms: percentile(warm, 0.5),
            warmP95Ms: percentile(warm, 0.95),
          })}\n`,
        );
        expect(hits.at(-1)).toBeGreaterThan(0);
        expect(hits.at(-2)).toBe(0);
        expect(percentile(warm, 0.95)).toBeLessThanOrEqual(
          WARM_P95_CEILING_MILLISECONDS,
        );
        expect(percentile(cold, 0.95)).toBeLessThanOrEqual(
          COLD_P95_CEILING_MILLISECONDS,
        );
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
    120_000,
  );
});
