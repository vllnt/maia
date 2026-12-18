import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { HOOK_EVENT_KINDS, WEBHOOK_SECRET_ENV_PREFIX } from "@maiaos/protocol";
import { Duration, Effect, Semaphore } from "effect";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { makeJournalReader } from "../../events/index.js";
import { readSession } from "../../session/storage/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { SOURCE_KINDS } from "../hook/index.js";
import { makeWebhooksDatabaseOperations } from "../index.js";
import { makePinnedFetch, verifyBody } from "../transport/index.js";

import { runWebhookTick, type WebhookEngineInput } from "./engine.js";
import { fenceOf } from "./fence.js";
import { isHookActive, recoverInFlight } from "./queue.js";

/** Real SQLite file, real loopback HTTP and the real pinned connector. */
const hookId = `hook_${"b".repeat(32)}`;
const goodSecret = "proof-secret".padEnd(32, "k");
const KINDS = [
  "session.started",
  "session.working",
  "session.idle",
  "session.blocked",
  "session.turn.completed",
  "session.ended",
] as const;

type Seen = {
  readonly body: string;
  readonly key: string;
  readonly verified: boolean;
};

let directory: string;
let server: Server;
let port: number;
let seen: Seen[];
let receiverSecret: string;
let stall: boolean;
let connectionClosed: boolean;

const headerOf = (request: IncomingMessage, name: string) =>
  String(request.headers[name] ?? "");

const markClosed = () => {
  connectionClosed = true;
};

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString());
    });
  });

const startReceiver = async () => {
  server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const verified = verifyBody({
        body: new TextEncoder().encode(body),
        nowSeconds: Date.now() / 1000,
        secret: receiverSecret,
        signature: headerOf(request, "maia-signature"),
        timestamp: headerOf(request, "maia-timestamp"),
      });
      seen.push({ body, key: headerOf(request, "idempotency-key"), verified });
      if (stall) return;
      response.statusCode = verified ? 204 : 401;
      response.end();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  port = (server.address() as AddressInfo).port;
};

const openMigrated = (path: string) => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2026-11-03T09:00:00.000Z");
  return database;
};

/**
 * Migrating a new database runs every migration synchronously: 0.5 s here and
 * over 20 s on a loaded CI runner, where it blocked the test's own timeout.
 * The file migrates one database and each test starts from a copy of it.
 */
let template: string;

const openDatabase = () => {
  const path = join(directory, "node.db");
  if (!existsSync(path)) copyFileSync(template, path);
  return openMigrated(path);
};

const addHook = (
  database: DatabaseSync,
  events: readonly string[] = KINDS,
  allowPrivate = true,
) => {
  database
    .prepare(
      `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
       VALUES (?, 'actor_local_user', ?, 'active', 1, '', '2026-11-03T00:00:00.000Z', '2026-11-03T00:00:00.000Z')`,
    )
    .run(
      hookId,
      JSON.stringify({
        // The receiver listens on loopback, which a hook reaches when it allows private addresses.
        allowPrivate,
        events,
        filters: [],
        secretEnv: `${WEBHOOK_SECRET_ENV_PREFIX}HOOK`,
        url: `http://127.0.0.1:${String(port)}/hook`,
      }),
    );
};

const append = (
  database: DatabaseSync,
  [kind, aggregateType]: readonly [string, string],
  payload: Record<string, unknown>,
) => {
  inImmediateTransaction(database, () => {
    appendDerivedEvent(database, {
      aggregateId: "session_1",
      aggregateType,
      kind,
      payloadJson: JSON.stringify(payload),
      recordedAt: "2026-11-03T10:00:00.000Z",
    });
  });
};

const journalEveryKind = (database: DatabaseSync) => {
  append(database, ["session.runtime.started", "session"], {});
  append(database, ["session.activity.changed", "session-activity"], {
    from: "idle",
    to: "working",
  });
  append(database, ["session.activity.changed", "session-activity"], {
    from: "working",
    to: "idle",
  });
  append(database, ["session.activity.changed", "session-activity"], {
    approvalId: "approval_1",
    from: "idle",
    to: "waiting_approval",
  });
  append(database, ["turn.completed", "turn"], { turnId: "turn_1" });
  append(database, ["session.stopped", "session"], {});
};

const announceUpdate = (database: DatabaseSync) =>
  Effect.runPromise(
    makeWebhooksDatabaseOperations(
      database,
      Effect.runSync(Semaphore.make(1)),
    ).recordUpdateDone({ to: "1.2.3-canary.4", updateId: "update_1" }),
  );

const engineInput = (database: DatabaseSync): WebhookEngineInput => ({
  database,
  pollInterval: Duration.millis(5),
  random: () => 1,
  services: Effect.succeed({
    authorize: () => Effect.succeed(true),
    fetch: (allowPrivate) => (request, init) => {
      const sent = makePinnedFetch({ allowPrivate })(request, init);
      sent.then(markClosed, markClosed);
      return sent;
    },
    nodeId: "node_1",
    secret: () => Effect.succeed(goodSecret),
  }),
  store: {
    atLock: (body) =>
      Effect.sync(() =>
        inImmediateTransaction(database, () =>
          body(database, new Date().toISOString()),
        ),
      ),
    reader: makeJournalReader({
      database,
      key: Effect.succeed(Buffer.alloc(32, 1)),
      visibleKinds: () => new Set(SOURCE_KINDS),
    }),
    readSession,
  },
});

const states = (database: DatabaseSync) =>
  database
    .prepare("SELECT state, error_class AS errorClass FROM webhook_deliveries")
    .all()
    .map((row) => `${String(row.state)}:${String(row.errorClass ?? "")}`);

/** Ticks until no delivery is pending, retrying or in flight, or the deadline passes. */
const drain = (database: DatabaseSync, input: WebhookEngineInput) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.repeat(
        runWebhookTick(input).pipe(Effect.andThen(Effect.sleep(20))),
        {
          until: () =>
            Number(
              database
                .prepare(
                  "SELECT count(*) AS n FROM webhook_deliveries WHERE state IN ('pending','in_flight','retry')",
                )
                .get()?.n,
            ) === 0,
        },
      ),
    ).pipe(Effect.timeout(Duration.seconds(10))),
  );

beforeAll(() => {
  template = join(mkdtempSync(join(tmpdir(), "wh-template-")), "node.db");
  openMigrated(template).close();
});

afterAll(() => {
  rmSync(dirname(template), { force: true, recursive: true });
});

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "wh-"));
  seen = [];
  receiverSecret = goodSecret;
  stall = false;
  connectionClosed = false;
  await startReceiver();
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(directory, { force: true, recursive: true });
});

describe("delivery to a real receiver", () => {
  it("delivers the six Session lifecycle kinds signed, once each", async () => {
    const database = openDatabase();
    addHook(database);
    journalEveryKind(database);
    await drain(database, engineInput(database));
    expect(
      seen.map(
        (call) =>
          (JSON.parse(call.body) as { event: { kind: string } }).event.kind,
      ),
    ).toEqual([...KINDS]);
    expect(seen.every((call) => call.verified)).toBe(true);
    expect(new Set(seen.map((call) => call.key)).size).toBe(KINDS.length);
    database.close();
  });

  it("delivers every hook kind signed, once each", async () => {
    const database = openDatabase();
    addHook(database, HOOK_EVENT_KINDS);
    journalEveryKind(database);
    append(database, ["approval.requested", "approval"], {
      approvalId: "approval_1",
      kind: "tool",
      sessionId: "session_1",
      status: "pending",
      turnId: "turn_1",
    });
    append(database, ["approval.resolved", "approval"], {
      actorId: "actor_local_user",
      approvalId: "approval_1",
      kind: "tool",
      sessionId: "session_1",
      status: "approved",
      turnId: "turn_1",
    });
    const question = {
      interactionId: "interaction_1",
      projectId: "project_1",
      sessionId: "session_1",
    };
    append(database, ["interaction.created", "interaction"], {
      ...question,
      lifecycleStatus: "pending",
    });
    append(database, ["interaction.answered", "interaction"], {
      ...question,
      lifecycleStatus: "answered",
    });
    const stalled = { kind: "stall", rule: "S1", sessionId: "session_1" };
    append(database, ["drift.raised", "session-drift"], stalled);
    append(database, ["drift.settled", "session-drift"], stalled);
    append(database, ["node.memory.changed", "node"], {
      availablePercent: 9,
      level: "refuse",
      previousLevel: "warn",
      thresholdPercent: 10,
    });
    append(database, ["session.created", "session"], { adoptedFrom: {} });
    append(database, ["session.runtime.failed", "session"], {
      reason: "spawn_failed",
    });
    append(database, ["turn.failed", "turn"], {
      reason: "model_error",
      turnId: "turn_2",
    });
    append(database, ["admission.refused", "admission"], {
      reasonClass: "saturated",
      scope: "session.headroom",
    });
    append(database, ["node.started", "node"], { previousShutdown: "clean" });
    append(database, ["node.stopping", "node"], { reason: "stop" });
    append(database, ["update.done", "update"], {
      to: "1.2.3-canary.4",
      updateId: "update_1",
    });
    database
      .prepare(
        `INSERT INTO webhook_deliveries(delivery_id, webhook_id, event_id, kind, state, attempts, created_at, updated_at)
         VALUES ('delivery_${"0".repeat(32)}', ?, 'evt_test_${"0".repeat(32)}', 'webhook.test', 'pending', 0,
                 '2026-11-03T10:00:00.000Z', '2026-11-03T10:00:00.000Z')`,
      )
      .run(hookId);
    await drain(database, engineInput(database));
    const kinds = seen.map(
      (call) =>
        (JSON.parse(call.body) as { event: { kind: string } }).event.kind,
    );
    expect([...kinds].sort()).toEqual([...HOOK_EVENT_KINDS].sort());
    expect(seen.every((call) => call.verified)).toBe(true);
    database.close();
  });

  it("parks, never retries, a delivery whose signature the receiver rejects", async () => {
    receiverSecret = "another-secret";
    const database = openDatabase();
    addHook(database);
    append(database, ["session.runtime.started", "session"], {});
    await drain(database, engineInput(database));
    expect(seen).toHaveLength(1);
    expect(states(database)).toEqual(["dead:http_401"]);
    database.close();
  });

  it("parks after one attempt, never reaching the receiver, a delivery to the Node's loopback from a hook that does not allow private addresses", async () => {
    const database = openDatabase();
    addHook(database, KINDS, false);
    append(database, ["session.runtime.started", "session"], {});
    await drain(database, engineInput(database));
    expect(seen).toHaveLength(0);
    expect(states(database)).toEqual(["dead:address_refused"]);
    expect(
      database.prepare("SELECT attempts FROM webhook_deliveries").get(),
    ).toEqual({ attempts: 1 });
    database.close();
  });

  it("loses nothing when the Node dies mid-delivery and reopens its database", async () => {
    const first = openDatabase();
    addHook(first);
    journalEveryKind(first);
    stall = true;
    // Closing the scope interrupts the send mid-request, as a kill would.
    await Effect.runPromise(
      Effect.scoped(
        runWebhookTick(engineInput(first)).pipe(
          Effect.andThen(Effect.sleep(200)),
        ),
      ),
    );
    expect(seen).toHaveLength(1);
    first.close();
    stall = false;
    seen = [];
    const second = openDatabase();
    inImmediateTransaction(second, () =>
      recoverInFlight(second, new Date().toISOString()),
    );
    await drain(second, engineInput(second));
    expect(seen.map((call) => call.key)).toHaveLength(KINDS.length);
    expect(new Set(seen.map((call) => call.key)).size).toBe(KINDS.length);
    expect(states(second).every((state) => state === "delivered:")).toBe(true);
    second.close();
  });

  it("sends a retained body again after its journal row expired", async () => {
    const database = openDatabase();
    addHook(database);
    append(database, ["session.runtime.started", "session"], {});
    await drain(database, engineInput(database));
    expect(seen).toHaveLength(1);
    const [first] = seen;
    database.exec("DELETE FROM domain_events");
    database.exec(
      `UPDATE webhook_deliveries SET state = 'pending', attempts = 0,
         next_attempt_at = NULL, error_class = NULL`,
    );
    await drain(database, engineInput(database));
    expect(seen).toHaveLength(2);
    expect(seen[1]?.body).toBe(first?.body);
    expect(seen[1]?.key).toBe(first?.key);
    expect(seen[1]?.verified).toBe(true);
    database.close();
  });

  it("delivers update.done once when a restarted Node announces the same update again", async () => {
    // Two boots announce one update: the update ID dedupes it across a restart. release/guard.test.ts covers an applying and a selected record both naming the update.
    const first = openDatabase();
    addHook(first, ["update.done"]);
    await announceUpdate(first);
    await drain(first, engineInput(first));
    first.close();
    const second = openDatabase();
    await announceUpdate(second);
    await drain(second, engineInput(second));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.verified).toBe(true);
    second.close();
  });

  it("returns from a removal only after the interrupted request's socket is closed", async () => {
    const database = openDatabase();
    addHook(database);
    append(database, ["session.runtime.started", "session"], {});
    stall = true;
    const closedAtReturn = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* runWebhookTick(engineInput(database));
          yield* Effect.repeat(Effect.sleep(5), {
            until: () => seen.length > 0,
          });
          database.prepare("UPDATE webhooks SET state = 'removed'").run();
          yield* fenceOf(database).drainInactive((id) =>
            isHookActive(database, id),
          );
          return connectionClosed;
        }),
      ),
    );
    expect(closedAtReturn).toBe(true);
    database.close();
  });
});
