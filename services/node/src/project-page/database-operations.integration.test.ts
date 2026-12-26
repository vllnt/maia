import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { storeConnection } from "../storage/transaction/index.js";
import {
  makeMigratedTestDatabaseFile,
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

import { makeProjectPageDatabaseOperations } from "./database-operations.js";
import { insertHomePage } from "./home/index.js";
import type { ProjectPageRequest, ProjectPageResult } from "./stored/index.js";
import {
  createdPageId,
  createNotes,
  HOME_01,
  noteBlock,
  OPERATOR,
  patch,
  setText,
} from "./testing/store-fixture.js";

/**
 * Each Page write through the kernel: the command lookup, the change, its
 * event and its receipt share one immediate transaction under the Node's
 * writer lock, and a replay looks its receipt up inside one too.
 */

const scope = { projectId: "project_01" } as const;

/** The five writes in an order that lands each, with the same command ID sent for different input. */
const writesOf = (notes: string) =>
  [
    {
      request: patch("command_patch", [setText("blk_note", "Final.")], {
        pageId: notes,
      }),
      variant: patch("command_patch", [setText("blk_note", "Other.")], {
        pageId: notes,
      }),
    },
    {
      request: {
        method: "project.page.move",
        parameters: {
          ...scope,
          after: HOME_01,
          commandId: "command_move",
          pageId: notes,
        },
      },
      variant: {
        method: "project.page.move",
        parameters: {
          ...scope,
          before: HOME_01,
          commandId: "command_move",
          pageId: notes,
        },
      },
    },
    {
      request: {
        method: "project.page.archive",
        parameters: {
          ...scope,
          commandId: "command_archive",
          expectedRevision: "2",
          pageId: notes,
        },
      },
      variant: {
        method: "project.page.archive",
        parameters: {
          ...scope,
          commandId: "command_archive",
          expectedRevision: "9",
          pageId: notes,
        },
      },
    },
    {
      request: {
        method: "project.page.restore",
        parameters: {
          ...scope,
          commandId: "command_restore",
          expectedRevision: "3",
          pageId: notes,
          toRevision: "1",
        },
      },
      variant: {
        method: "project.page.restore",
        parameters: {
          ...scope,
          commandId: "command_restore",
          expectedRevision: "3",
          pageId: notes,
          toRevision: "2",
        },
      },
    },
  ] satisfies readonly {
    readonly request: ProjectPageRequest;
    readonly variant: ProjectPageRequest;
  }[];

const create = createNotes([noteBlock("blk_note")]);
/** The create above with another title. */
const createVariant: ProjectPageRequest = {
  method: "project.page.create",
  parameters: {
    blocks: [noteBlock("blk_note")],
    commandId: "command_create_blk_note",
    projectId: "project_01",
    purpose: "The release notes an agent keeps.",
    slug: "notes",
    title: "Other",
  },
};

const deliveryOf = (result: ProjectPageResult) =>
  "delivery" in result ? result.delivery : "none";

const receiptOf = (result: ProjectPageResult | undefined) =>
  result !== undefined && "receipt" in result ? result.receipt : undefined;

const codeOf = <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
) => Effect.map(Effect.flip(effect), ({ code }) => code);

const count = (database: DatabaseSync, table: string): number =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);

/** Every row a Page write may change. */
const written = (database: DatabaseSync) => ({
  events: count(database, "domain_events"),
  pages: count(database, "project_pages"),
  receipts: count(database, "command_receipts"),
  revisions: count(database, "project_page_revisions"),
  state: database
    .prepare(
      "SELECT page_id, state, position FROM project_pages ORDER BY page_id",
    )
    .all(),
});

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

/** The Page operations over `database`, whose `project_01` has its Home. */
const pagesOver = (database: DatabaseSync, home: DatabaseSync = database) =>
  Effect.gen(function* () {
    insertHomePage(storeConnection(home), "project_01", sessionTestRecordedAt);
    const semaphore = yield* Semaphore.make(1);
    const operations = makeProjectPageDatabaseOperations({
      database,
      makeId: Effect.succeed("test_notes"),
      semaphore,
    });
    return {
      run: (request: ProjectPageRequest) =>
        operations.executeProjectPageRequest(OPERATOR, request),
      semaphore,
    };
  });

/** A migrated database file with `project_01`, closed and removed with the test's scope. */
const databaseFile = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-pages-kernel-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const path = join(root, "node.sqlite");
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const opened = makeMigratedTestDatabaseFile(path, sessionTestRecordedAt);
      seedSessionTestWorkspace(opened, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
      return opened;
    }),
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

describe("Project Page writes through the kernel", () => {
  it.effect(
    "looks each command up inside the transaction that writes its receipt, and replays inside one",
    () =>
      Effect.gen(function* () {
        const raw = makeSessionTestDatabase();
        const { connection, statements } = traced(raw);
        const { run } = yield* pagesOver(connection, raw);
        const sent = (request: ProjectPageRequest) =>
          Effect.gen(function* () {
            statements.length = 0;
            const result = yield* run(request);
            return { result, statements: [...statements] };
          });
        const first = yield* sent(create);
        const notes = createdPageId(first.result);
        const requests = [
          create,
          ...writesOf(notes).map(({ request }) => request),
        ];
        const news = [
          first,
          ...(yield* Effect.forEach(requests.slice(1), sent)),
        ];
        news.forEach(({ result, statements: seen }) => {
          expect(deliveryOf(result)).toBe("new");
          const [lookup] = seen;
          expect(lookup?.kind).toBe("lookup");
          expect(lookup?.transaction).toBeGreaterThan(0);
          expect(seen.filter(({ kind }) => kind === "write")).toEqual([
            { kind: "write", transaction: lookup?.transaction },
          ]);
          expect(
            seen.every(
              ({ transaction }) => transaction === lookup?.transaction,
            ),
          ).toBe(true);
        });
        const replays = yield* Effect.forEach(requests, sent);
        replays.forEach(({ result, statements: seen }, index) => {
          expect(result).toEqual({
            ...news[index]?.result,
            delivery: "duplicate",
            ...("pages" in result ? { pages: result.pages } : {}),
          });
          expect(seen).toHaveLength(1);
          expect(seen[0]?.kind).toBe("lookup");
          expect(seen[0]?.transaction).toBeGreaterThan(0);
        });
      }),
  );

  it.effect(
    "answers a replay storage_failed while another connection holds the write lock, then its first answer",
    () =>
      Effect.gen(function* () {
        const { database, path } = yield* databaseFile;
        const { run } = yield* pagesOver(database);
        const notes = createdPageId(yield* run(create));
        const requests = [
          create,
          ...writesOf(notes).map(({ request }) => request),
        ];
        const firsts = [
          yield* run(create),
          ...(yield* Effect.forEach(requests.slice(1), run)),
        ];
        const after = written(database);
        const held = yield* Effect.scoped(
          Effect.andThen(
            competingWriter(path),
            Effect.forEach(requests, (request) => codeOf(run(request))),
          ),
        );
        expect(held).toEqual(requests.map(() => "storage_failed"));
        const replays = yield* Effect.forEach(requests, run);
        expect(replays.map(deliveryOf)).toEqual(
          requests.map(() => "duplicate"),
        );
        expect(replays.map(receiptOf)).toEqual(firsts.map(receiptOf));
        expect(written(database)).toEqual(after);
      }),
  );

  it.effect(
    "refuses the same command ID with different input for each write, with no write",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const { run } = yield* pagesOver(database);
        const notes = createdPageId(yield* run(create));
        const writes = writesOf(notes);
        yield* Effect.forEach(writes, ({ request }) => run(request));
        const after = written(database);
        const codes = yield* Effect.forEach(
          [createVariant, ...writes.map(({ variant }) => variant)],
          (variant) => codeOf(run(variant)),
        );
        expect(codes).toEqual(codes.map(() => "storage_conflict"));
        expect(codes).toHaveLength(5);
        expect(written(database)).toEqual(after);
      }),
  );
});

describe("Project Page requests decode whole before the writer lock", () => {
  // Each refusal answers while the test holds the writer lock; one that
  // waited for it would hang on the test clock until Vitest's timeout.
  it.effect(
    "refuses an extra top-level key as frame_invalid for every Page operation, with no write",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const { run, semaphore } = yield* pagesOver(database);
        const notes = createdPageId(yield* run(create));
        const requests: readonly ProjectPageRequest[] = [
          { method: "project.page.list", parameters: scope },
          {
            method: "project.page.show",
            parameters: { ...scope, slug: "home" },
          },
          {
            method: "project.page.history",
            parameters: { ...scope, pageId: notes },
          },
          createNotes([noteBlock("blk_other")]),
          ...writesOf(notes).map(({ request }) => request),
        ];
        const before = written(database);
        const codes = yield* semaphore.withPermit(
          Effect.forEach(
            requests.map((request) => ({ ...request, extra: true })),
            (request) => codeOf(run(request)),
          ),
        );
        expect(new Set(requests.map(({ method }) => method)).size).toBe(8);
        expect(codes).toEqual(requests.map(() => "frame_invalid"));
        expect(written(database)).toEqual(before);
      }),
  );
});
