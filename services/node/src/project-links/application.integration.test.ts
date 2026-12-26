import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { ProjectLinkChange } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { kernelCall } from "../kernel/index.js";
import {
  makeMigratedTestDatabaseFile,
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

import {
  makeProjectLinksDatabaseOperations,
  type ProjectLinksDatabaseOperations,
} from "./application.js";
import type { ProjectLinksResult } from "./contract.js";

/**
 * A confirmation through the kernel: the command lookup, the proof, the
 * change, its event and its receipt share one immediate transaction under
 * the Node's writer lock, and a replay looks its receipt up inside one too.
 */

const START = Date.parse("2026-12-06T09:00:00.000Z");
const actorId = "actor_local_user";
/** A Project another Node holds: this Node has no row for it. */
const scope = {
  containerId: "container_remote",
  projectId: "project_remote01",
} as const;
const change: ProjectLinkChange = {
  kind: "link",
  target: { host: "github.com", kind: "repo", repository: "o/app" },
};

/** A preview of `commandId`, then the confirmation it allows, through the kernel. */
const previewed = (
  operations: ProjectLinksDatabaseOperations,
  commandId: string,
) =>
  Effect.map(
    operations.executeProjectLinksRequest(actorId, {
      method: "project.links.change.preview",
      parameters: { ...scope, change, commandId },
    }),
    (preview) => {
      if (preview.method !== "project.links.change.preview")
        throw new Error("Expected a preview.");
      const parameters = {
        ...scope,
        change: preview.change,
        commandId: preview.commandId,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      };
      return kernelCall(operations.confirmProjectLinksChange, {
        authenticate: Effect.succeed({ actorId }),
        input: parameters,
      });
    },
  );

const deliveryOf = (result: ProjectLinksResult) =>
  result.method === "project.links.change.confirm" ? result.delivery : "none";

const codeOf = <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);

type ReceiptStatement = {
  readonly kind: "lookup" | "write";
  /** The order of the immediate transaction open at its preparation; absent outside one. */
  readonly transaction?: number;
};

/**
 * The connection as the operations see it, with the receipt statements it
 * prepares and the immediate transaction open at each.
 */
const traced = (database: DatabaseSync) => {
  let opened = 0;
  const statements: ReceiptStatement[] = [];
  const record = (kind: ReceiptStatement["kind"]) => {
    statements.push(
      database.isTransaction ? { kind, transaction: opened } : { kind },
    );
  };
  const connection = new Proxy(database, {
    get: (target, key) => {
      if (key === "exec")
        return (sql: string) => {
          if (sql.startsWith("BEGIN IMMEDIATE")) opened += 1;
          target.exec(sql);
        };
      if (key === "prepare")
        return (sql: string) => {
          if (sql.includes("FROM command_receipts WHERE command_id"))
            record("lookup");
          if (sql.includes("INSERT INTO command_receipts")) record("write");
          return target.prepare(sql);
        };
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      return bound;
    },
  });
  return { connection, statements };
};

/** A migrated database file, closed and removed with the test's scope. */
const databaseFile = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-links-kernel-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const path = join(root, "node.sqlite");
  const database = yield* Effect.acquireRelease(
    Effect.sync(() =>
      makeMigratedTestDatabaseFile(path, sessionTestRecordedAt),
    ),
    (opened) =>
      Effect.sync(() => {
        if (opened.isOpen) opened.close();
      }),
  );
  return { database, path };
});

/** A second connection to `path` that holds SQLite's write lock until the scope closes. */
const competingWriter = (path: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const other = new DatabaseSync(path);
      other.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
      return other;
    }),
    (other) =>
      Effect.sync(() => {
        if (other.isTransaction) other.exec("ROLLBACK");
        other.close();
      }),
  );

/** Every row a confirmation writes. */
const written = (database: DatabaseSync) => ({
  events: count(database, "domain_events"),
  links: count(database, "project_links"),
  receipts: count(database, "command_receipts"),
});

describe("project.links.change.confirm through the kernel", () => {
  it.effect(
    "looks the command up inside the transaction that writes its receipt, and replays inside one",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const { connection, statements } = traced(makeSessionTestDatabase());
        const operations = makeProjectLinksDatabaseOperations(
          connection,
          yield* Semaphore.make(1),
        );
        const confirm = yield* previewed(operations, "command_kernel");
        statements.length = 0;
        const first = yield* confirm;
        expect(deliveryOf(first)).toBe("new");
        const [lookup, ...rest] = statements;
        expect(lookup).toEqual({ kind: "lookup", transaction: 2 });
        expect(rest.filter(({ kind }) => kind === "write")).toEqual([
          { kind: "write", transaction: 2 },
        ]);

        statements.length = 0;
        const replay = yield* confirm;
        expect(replay).toEqual({ ...first, delivery: "duplicate" });
        expect(statements).toEqual([{ kind: "lookup", transaction: 3 }]);
      }),
  );

  it.effect(
    "answers a replay storage_failed while another connection holds the write lock, then its first answer",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(START);
        const { database, path } = yield* databaseFile;
        const operations = makeProjectLinksDatabaseOperations(
          database,
          yield* Semaphore.make(1),
        );
        const confirm = yield* previewed(operations, "command_kernel");
        const first = yield* confirm;
        const after = written(database);
        const held = yield* Effect.scoped(
          Effect.andThen(competingWriter(path), codeOf(confirm)),
        );
        expect(held).toBe("storage_failed");
        const replay = yield* confirm;
        expect(replay).toEqual({ ...first, delivery: "duplicate" });
        expect(written(database)).toEqual(after);
      }),
  );
});
