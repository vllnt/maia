import { DatabaseSync } from "node:sqlite";

import { WEBHOOK_SECRET_ENV_PREFIX } from "@maiaos/protocol";
import { Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import { beforeEach, describe, expect, it } from "vitest";

import { makeJournalReader } from "../../events/index.js";
import { createSession, readSession } from "../../session/storage/index.js";
import { sessionCreateRequestDigest } from "../../session/storage/record/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import {
  applyMigrations,
  configureDatabase,
} from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { SOURCE_KINDS } from "../hook/index.js";
import { verifyBody } from "../transport/index.js";

import {
  runWebhookTick,
  startWebhookEngine,
  type WebhookEngineInput,
} from "./engine.js";
import { fenceOf } from "./fence.js";
import { ingestHook } from "./ingest.js";
import {
  claimDue,
  enqueueDelivery,
  isHookActive,
  listActiveHooks,
  MAX_ATTEMPTS,
  recoverInFlight,
  setCursor,
} from "./queue.js";
import { sendDelivery } from "./send.js";

const hookId = `hook_${"a".repeat(32)}`;
const secret = "s3cret-value".padEnd(32, "k");
const signingVariable = `${WEBHOOK_SECRET_ENV_PREFIX}HOOK`;
const spec = {
  allowPrivate: false,
  events: ["session.idle", "session.blocked", "session.ended"],
  filters: [],
  secretEnv: signingVariable,
  url: "https://receiver.example/hook",
};
const NOW = Date.parse("2026-11-03T10:00:00.000Z");

type Call = {
  readonly body: string;
  readonly headers: Record<string, string>;
};

let database: DatabaseSync;
let clock: number;
let calls: Call[];
let statuses: number[];
let authorized: boolean;
let secretValue: string;
let secretReads: string[];

const hasHook = (state = "active", stored: object = spec) => {
  database
    .prepare(
      `INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at)
       VALUES (?, 'actor_local_user', ?, ?, 1, '', '2026-11-03T09:00:00.000Z', '2026-11-03T09:00:00.000Z')`,
    )
    .run(hookId, JSON.stringify(stored), state);
};

const journal = (
  to: string,
  extra: Record<string, unknown> = {},
  recordedAt = "2026-11-03T10:00:00.000Z",
) => {
  inImmediateTransaction(database, () => {
    appendDerivedEvent(database, {
      aggregateId: "session_1",
      aggregateType: "session-activity",
      kind: "session.activity.changed",
      payloadJson: JSON.stringify({
        from: to === "working" ? "idle" : "working",
        to,
        ...extra,
      }),
      recordedAt,
    });
  });
};

const requestApproval = (approvalId: string) => {
  sessionEvent("approval.requested", {
    approvalId,
    kind: "tool",
    sessionId: "session_1",
    status: "pending",
    turnId: "turn_1",
  });
};

const approvalRow = (approvalId: string, status: string) => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO session_approvals(approval_id, session_id, turn_id, kind, status, record_json, created_at, expires_at)
       VALUES (?, 'session_1', 'turn_1', 'tool', ?, '{}', '2026-11-03T10:00:00.000Z', '2026-11-03T11:00:00.000Z')`,
    )
    .run(approvalId, status);
};

const notedApprovals = () =>
  Number(
    database.prepare("SELECT count(*) AS n FROM webhook_approvals").get()?.n,
  );

const never = (): undefined => undefined;

const markRegistration = () => {
  database
    .prepare(
      "UPDATE webhooks SET start_sequence = (SELECT MAX(global_sequence) FROM domain_events)",
    )
    .run();
};

const sessionEvent = (kind: string, payload: Record<string, unknown> = {}) => {
  inImmediateTransaction(database, () => {
    appendDerivedEvent(database, {
      aggregateId: "session_1",
      aggregateType: "session",
      kind,
      payloadJson: JSON.stringify(payload),
      recordedAt: "2026-11-03T10:00:00.000Z",
    });
  });
};

const kindsQueued = () =>
  rows().map((row) => String((row as { kind: unknown }).kind));

const fakeFetch: typeof globalThis.fetch = (_url, init) => {
  calls.push({
    body:
      init?.body instanceof Uint8Array
        ? new TextDecoder().decode(init.body)
        : String(init?.body),
    headers: Object.fromEntries(new Headers(init?.headers).entries()),
  });
  return Promise.resolve(
    new Response(undefined, { status: statuses.shift() ?? 204 }),
  );
};

const input = (): WebhookEngineInput => ({
  database,
  pollInterval: Duration.millis(5),
  random: () => 1,
  services: Effect.succeed({
    authorize: () => Effect.succeed(authorized),
    fetch: () => fakeFetch,
    nodeId: "node_1",
    secret: (name) =>
      Effect.sync(() => {
        secretReads.push(name);
        return secretValue;
      }),
  }),
  store: {
    atLock: (body) =>
      Effect.sync(() =>
        inImmediateTransaction(database, () =>
          body(database, new Date(clock).toISOString()),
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

const settled = Effect.gen(function* () {
  yield* Effect.repeat(Effect.sleep(Duration.millis(5)), {
    until: () =>
      Number(
        database
          .prepare(
            "SELECT count(*) AS n FROM webhook_deliveries WHERE state = 'in_flight'",
          )
          .get()?.n,
      ) === 0,
  });
});

const tick = () =>
  Effect.runPromise(
    Effect.scoped(runWebhookTick(input()).pipe(Effect.andThen(settled))),
  );

const rows = () =>
  database
    .prepare(
      "SELECT state, attempts, error_class AS errorClass, kind FROM webhook_deliveries ORDER BY sequence",
    )
    .all();

beforeEach(() => {
  database = makeSessionTestDatabase();
  clock = NOW;
  calls = [];
  statuses = [];
  authorized = true;
  secretValue = secret;
  secretReads = [];
});

describe("webhook engine", () => {
  it("delivers a signed, metadata-only body for a matching event", async () => {
    hasHook();
    journal("working");
    journal("idle");
    await tick();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      attempts: 1,
      kind: "session.idle",
      state: "delivered",
    });
    const [call] = calls;
    expect(call).toBeDefined();
    expect(
      verifyBody({
        body: new TextEncoder().encode(call?.body),
        nowSeconds: Date.now() / 1000,
        secret,
        signature: call?.headers["maia-signature"] ?? "",
        timestamp: call?.headers["maia-timestamp"] ?? "",
      }),
    ).toBe(true);
    expect(JSON.parse(call?.body ?? "{}")).toMatchObject({
      context: { sessionId: "session_1" },
      event: { kind: "session.idle" },
      sample: false,
    });
    expect(Object.keys(call?.headers ?? {})).not.toContain("traceparent");
    expect(call?.headers["idempotency-key"]).toMatch(/^event_/u);
  });

  it("ingests an event once however often the pass runs", async () => {
    hasHook();
    journal("idle");
    await tick();
    await tick();
    expect(rows()).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("retries a server error with the same event ID and delivers on the next due pass", async () => {
    hasHook();
    journal("idle");
    statuses = [503, 204];
    await tick();
    expect(rows()).toEqual([
      {
        attempts: 1,
        errorClass: "http_503",
        kind: "session.idle",
        state: "retry",
      },
    ]);
    clock += 10 * 60_000;
    await tick();
    expect(rows()[0]).toMatchObject({ attempts: 2, state: "delivered" });
    expect(calls[1]?.headers["idempotency-key"]).toBe(
      calls[0]?.headers["idempotency-key"],
    );
  });

  it("parks a delivery after the attempt budget and on a final status", async () => {
    hasHook();
    journal("idle");
    statuses = [404];
    await tick();
    expect(rows()[0]).toMatchObject({ errorClass: "http_404", state: "dead" });
    statuses = Array.from({ length: MAX_ATTEMPTS }, () => 500);
    database
      .prepare(
        "UPDATE webhook_deliveries SET state = 'retry', attempts = 9, next_attempt_at = NULL",
      )
      .run();
    await tick();
    expect(rows()[0]).toMatchObject({ attempts: MAX_ATTEMPTS, state: "dead" });
  });

  it("denies a delivery whose creator lost the operator policy, without sending", async () => {
    hasHook();
    journal("idle");
    authorized = false;
    await tick();
    expect(rows()[0]).toMatchObject({
      errorClass: "authority_lost",
      state: "denied",
    });
    expect(calls).toHaveLength(0);
  });

  it("retries while the secret variable is missing and never sends unsigned", async () => {
    hasHook();
    journal("idle");
    secretValue = "";
    await tick();
    expect(rows()[0]).toMatchObject({
      errorClass: "secret_unavailable",
      state: "retry",
    });
    expect(calls).toHaveLength(0);
  });

  it("sends nothing for a removed hook", async () => {
    hasHook("removed");
    journal("idle");
    await tick();
    expect(rows()).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("recovers sends that were in flight with their attempts kept", async () => {
    hasHook();
    journal("idle");
    await tick();
    database
      .prepare(
        "UPDATE webhook_deliveries SET state = 'in_flight', attempts = 3",
      )
      .run();
    inImmediateTransaction(database, () =>
      recoverInFlight(database, new Date(clock).toISOString()),
    );
    expect(rows()[0]).toMatchObject({
      attempts: 3,
      errorClass: "interrupted",
      state: "retry",
    });
    statuses = [204];
    await tick();
    expect(rows()[0]).toMatchObject({ attempts: 4, state: "delivered" });
  });

  it("parks a send cut off at its last attempt instead of claiming an eleventh", async () => {
    hasHook();
    journal("idle");
    await tick();
    database
      .prepare(
        "UPDATE webhook_deliveries SET state = 'in_flight', attempts = ?",
      )
      .run(MAX_ATTEMPTS);
    inImmediateTransaction(database, () =>
      recoverInFlight(database, new Date(clock).toISOString()),
    );
    expect(rows()[0]).toMatchObject({
      attempts: MAX_ATTEMPTS,
      errorClass: "interrupted",
      state: "dead",
    });
    const before = calls.length;
    await tick();
    expect(calls).toHaveLength(before);
  });

  it("ends a running send before a removal returns, and sends nothing after", async () => {
    hasHook();
    journal("idle");
    let aborted = false;
    const hanging: typeof globalThis.fetch = (_url, init) => {
      calls.push({ body: "", headers: {} });
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    };
    const base = input();
    const hung: WebhookEngineInput = {
      ...base,
      services: base.services.pipe(
        Effect.map((services) => ({ ...services, fetch: () => hanging })),
      ),
    };
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* runWebhookTick(hung);
          yield* Effect.repeat(Effect.sleep(Duration.millis(5)), {
            until: () => calls.length === 1,
          });
          database.prepare("UPDATE webhooks SET state = 'removed'").run();
          database.prepare("DELETE FROM webhook_deliveries").run();
          yield* fenceOf(database).drainInactive((id) =>
            isHookActive(database, id),
          );
          expect(aborted).toBe(true);
        }),
      ),
    );
    await tick();
    expect(calls).toHaveLength(1);
  });

  it("delivers one session.ended per episode, however the Session ends", async () => {
    hasHook();
    sessionEvent("session.runtime.started");
    sessionEvent("session.stopped");
    sessionEvent("session.archived");
    await tick();
    expect(kindsQueued()).toEqual(["session.ended"]);
  });

  it("delivers a second session.ended after the Session ran again", async () => {
    hasHook();
    sessionEvent("session.runtime.started");
    sessionEvent("session.stopped");
    sessionEvent("session.runtime.resumed");
    sessionEvent("session.stopped");
    await tick();
    expect(kindsQueued()).toEqual(["session.ended", "session.ended"]);
  });

  it("delivers one session.blocked per approval, and one for a queued approval", async () => {
    hasHook();
    journal("waiting_approval", { approvalId: "approval_1", from: "working" });
    sessionEvent("approval.requested", {
      approvalId: "approval_1",
      kind: "tool",
      sessionId: "session_1",
      status: "pending",
      turnId: "turn_1",
    });
    sessionEvent("approval.requested", {
      approvalId: "approval_2",
      kind: "tool",
      sessionId: "session_1",
      status: "pending",
      turnId: "turn_1",
    });
    await tick();
    expect(kindsQueued()).toEqual(["session.blocked", "session.blocked"]);
  });

  it("keeps events recorded after registration even when the clock ran backward", async () => {
    journal("working");
    hasHook();
    markRegistration();
    journal("idle", {}, "2026-11-03T08:00:00.000Z");
    await tick();
    expect(kindsQueued()).toEqual(["session.idle"]);
  });

  it("skips events before registration even when their timestamp is later", async () => {
    journal("idle", {}, "2026-11-03T11:00:00.000Z");
    hasHook();
    markRegistration();
    await tick();
    expect(kindsQueued()).toEqual([]);
  });

  it("notifies an approval once after the spool dropped its earlier delivery", async () => {
    hasHook();
    sessionEvent("approval.requested", {
      approvalId: "approval_1",
      kind: "tool",
      sessionId: "session_1",
      status: "pending",
      turnId: "turn_1",
    });
    await tick();
    expect(kindsQueued()).toEqual(["session.blocked"]);
    database.prepare("DELETE FROM webhook_deliveries").run();
    sessionEvent("approval.requested", {
      approvalId: "approval_1",
      kind: "tool",
      sessionId: "session_1",
      status: "pending",
      turnId: "turn_1",
    });
    await tick();
    expect(kindsQueued()).toEqual([]);
  });

  it("notifies a queued approval once when its activity is read after newer approvals resolved it", async () => {
    hasHook();
    ["approval_a", "approval_b"].forEach((id) => {
      approvalRow(id, "pending");
      requestApproval(id);
    });
    await tick();
    // Newer approvals pile up, A resolves, B becomes front and resolves too, all before the next read.
    Array.from(
      { length: 30 },
      (_, index) => `approval_n${String(index)}`,
    ).forEach((id) => {
      approvalRow(id, "approved");
      requestApproval(id);
    });
    database.prepare("UPDATE session_approvals SET status = 'approved'").run();
    requestApproval("approval_b");
    await tick();
    expect(
      rows().filter(
        (row) => (row as { kind: string }).kind === "session.blocked",
      ),
    ).toHaveLength(32);
  });

  it("leaves no note or row when a removal commits between the read and the write", async () => {
    hasHook();
    requestApproval("approval_a");
    const base = input();
    const racing = {
      ...base.store,
      reader: {
        ...base.store.reader,
        readPage: (
          parameters: Parameters<typeof base.store.reader.readPage>[0],
        ) =>
          base.store.reader.readPage(parameters).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                database.prepare("UPDATE webhooks SET state = 'removed'").run();
              }),
            ),
          ),
      },
    };
    const [active] = listActiveHooks(database);
    if (active === undefined) throw new Error("hook missing");
    await Effect.runPromise(ingestHook(racing, active));
    expect(notedApprovals()).toBe(0);
    expect(rows()).toEqual([]);
  });

  it("notes only approvals the hook notifies", async () => {
    database
      .prepare(
        "INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at) VALUES (?, 'actor_local_user', ?, 'active', 1, '', '2026-11-03T09:00:00.000Z', '2026-11-03T09:00:00.000Z')",
      )
      .run(
        hookId,
        JSON.stringify({
          ...spec,
          filters: [{ key: "project", value: "project_1" }],
        }),
      );
    requestApproval("approval_x");
    await tick();
    expect(kindsQueued()).toEqual([]);
    expect(notedApprovals()).toBe(0);
  });

  it("holds admission while a removed hook's sockets stay open", async () => {
    const stuck = fenceOf(database).track(
      `hook_${"b".repeat(32)}`,
      () => new Promise<Response>(never),
    );
    Array.from({ length: 8 }).forEach(() => {
      void stuck("https://example.test/");
    });
    hasHook();
    journal("idle");
    await tick();
    expect(calls).toEqual([]);
    expect(kindsQueued()).toEqual(["session.idle"]);
  });

  it("sends one event per hook at a time, so a newer event never passes an older retry", async () => {
    hasHook();
    journal("idle");
    journal("working");
    journal("idle");
    statuses = [503];
    await tick();
    expect(rows()).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ state: "retry" });
    expect(rows()[1]).toMatchObject({ state: "pending" });
    clock += 10 * 60_000;
    await tick();
    expect(rows()[0]).toMatchObject({ state: "delivered" });
    expect(rows()[1]).toMatchObject({ state: "pending" });
    await tick();
    expect(
      rows().map((row) => String((row as { state: unknown }).state)),
    ).toEqual(["delivered", "delivered"]);
  });

  it("keeps the newest 100 settled deliveries of a hook", async () => {
    hasHook();
    Array.from({ length: 103 }).forEach(() => {
      journal("idle");
    });
    await Array.from({ length: 106 }).reduce<Promise<void>>(
      (previous) => previous.then(tick),
      Promise.resolve(),
    );
    expect(rows()).toHaveLength(100);
  });

  it("drops settled deliveries older than seven days", async () => {
    hasHook();
    journal("idle");
    await tick();
    expect(rows()).toHaveLength(1);
    clock += 8 * 24 * 60 * 60 * 1000;
    journal("idle");
    await tick();
    expect(rows()).toHaveLength(1);
  });

  it("ages settled rows out of a hook that receives nothing new", async () => {
    hasHook();
    journal("idle");
    await tick();
    expect(rows()).toHaveLength(1);
    clock += 8 * 24 * 60 * 60 * 1000;
    await tick();
    expect(rows()).toHaveLength(0);
  });

  it("marks a gap on the hook when the journal expired events it had not read", async () => {
    hasHook();
    const base = input();
    const reset = {
      ...base.store,
      reader: {
        readPage: () =>
          Effect.succeed({
            caughtUp: true,
            result: {
              head: "9",
              method: "events.read",
              next: "cursor_before_oldest",
              oldest: "5",
              reason: "position_pruned",
              status: "cursor_reset_required",
            },
          }),
      },
    } as unknown as typeof base.store;
    const [active] = listActiveHooks(database);
    if (active === undefined) throw new Error("hook missing");
    await Effect.runPromise(ingestHook(reset, active));
    const hook = database
      .prepare(
        "SELECT gap_oldest AS oldest, gap_resets AS resets, cursor FROM webhooks",
      )
      .get();
    expect(hook).toMatchObject({ cursor: "cursor_before_oldest", oldest: "5" });
    expect(Number(hook?.resets)).toBe(1);
  });

  it("admits nothing for a hook that already has a send in flight, a redelivered older row included", () => {
    hasHook();
    ["a", "b"].forEach((name) => {
      enqueueDelivery(database, {
        bodyJson: "{}",
        deliveryId: `delivery_${name}`,
        eventId: `evt_${name}`,
        kind: "session.idle",
        now: "2026-11-03T10:00:00.000Z",
        webhookId: hookId,
      });
    });
    database
      .prepare(
        "UPDATE webhook_deliveries SET state = 'in_flight' WHERE delivery_id = 'delivery_b'",
      )
      .run();
    expect(
      claimDue(database, { limit: 8, now: "2026-11-03T10:00:01.000Z" }),
    ).toEqual([]);
  });

  it("stops reading for a hook that holds 1,000 waiting rows and keeps its cursor", async () => {
    hasHook();
    Array.from({ length: 1005 }).forEach(() => {
      journal("idle");
    });
    const [active] = listActiveHooks(database);
    if (active === undefined) throw new Error("hook missing");
    const ingestAll = () =>
      Effect.runPromise(ingestHook(input().store, active));
    const cursorOf = () =>
      String(
        database.prepare("SELECT cursor FROM webhooks").get()?.cursor ?? "",
      );
    await ingestAll();
    expect(rows()).toHaveLength(1000);
    const atCap = cursorOf();
    await ingestAll();
    expect(rows()).toHaveLength(1000);
    expect(cursorOf()).toBe(atCap);
    database
      .prepare(
        "UPDATE webhook_deliveries SET state = 'delivered' WHERE sequence <= 10",
      )
      .run();
    await Effect.runPromise(
      ingestHook(input().store, { ...active, cursor: atCap }),
    );
    expect(rows()).toHaveLength(1005);
  });

  it("keeps the newest 100 parked deliveries and counts the dropped ones", async () => {
    hasHook();
    Array.from({ length: 105 }).forEach(() => {
      journal("idle");
    });
    statuses = Array.from({ length: 200 }, () => 404);
    await Array.from({ length: 106 }).reduce<Promise<void>>(
      (previous) => previous.then(tick),
      Promise.resolve(),
    );
    expect(rows()).toHaveLength(100);
    const hook = database
      .prepare("SELECT dropped_parked AS dropped FROM webhooks")
      .get();
    expect(Number(hook?.dropped)).toBe(5);
  });

  it("trims the parked list when recovery parks a send cut off at its last attempt", () => {
    hasHook();
    const insert = database.prepare(
      `INSERT INTO webhook_deliveries(delivery_id, webhook_id, event_id, kind, state, attempts, body_json, created_at, updated_at)
       VALUES (?, ?, ?, 'session.idle', ?, ?, '{}', '2026-11-03T09:00:00.000Z', '2026-11-03T09:00:00.000Z')`,
    );
    Array.from({ length: 100 }).forEach((_, index) => {
      const name = String(index).padStart(32, "0");
      insert.run(`delivery_${name}`, hookId, `evt_${name}`, "dead", 10);
    });
    const last = "f".repeat(32);
    insert.run(`delivery_${last}`, hookId, `evt_${last}`, "in_flight", 10);
    recoverInFlight(database, new Date(clock).toISOString());
    expect(rows()).toHaveLength(100);
    const hook = database
      .prepare("SELECT dropped_parked AS dropped FROM webhooks")
      .get();
    expect(Number(hook?.dropped)).toBe(1);
  });

  it("sends a goal drift with no label, selects it by one, and leaves the label on every other kind", async () => {
    const marker = "MARKER-label-do-not-send";
    const parameters = {
      commandId: "command_labelled",
      expectedRevision: "0",
      labels: { owner: marker },
      workspaceId: "workspace_01",
    } as const;
    const sessionId = createSession(
      database,
      {
        actorId: "actor_local_user",
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      "2026-11-03T09:00:00.000Z",
    ).session.id;
    database
      .prepare(
        "INSERT INTO webhooks(webhook_id, actor_id, spec_json, state, revision, cursor, created_at, updated_at) VALUES (?, 'actor_local_user', ?, 'active', 1, '', '2026-11-03T09:00:00.000Z', '2026-11-03T09:00:00.000Z')",
      )
      .run(
        hookId,
        JSON.stringify({
          ...spec,
          events: ["drift.raised", "drift.settled", "session.idle"],
          filters: [{ key: "label.owner", value: marker }],
        }),
      );
    markRegistration();
    const append = (
      [kind, aggregateType]: readonly [string, string],
      payload: Record<string, unknown>,
    ) => {
      inImmediateTransaction(database, () => {
        appendDerivedEvent(database, {
          aggregateId: sessionId,
          aggregateType,
          kind,
          payloadJson: JSON.stringify(payload),
          recordedAt: "2026-11-03T10:00:00.000Z",
        });
      });
    };
    const stalled = { kind: "stall", rule: "S1", sessionId };
    append(["drift.raised", "session-drift"], stalled);
    append(["drift.settled", "session-drift"], stalled);
    append(["session.activity.changed", "session-activity"], {
      from: "working",
      to: "idle",
    });
    // One event per hook goes out per pass.
    await tick();
    await tick();
    await tick();
    const bodies = calls.map(
      ({ body }) =>
        JSON.parse(body) as {
          readonly context: Readonly<Record<string, unknown>>;
          readonly event: { readonly data: unknown; readonly kind: string };
        },
    );
    expect(bodies.map(({ event }) => event.kind)).toEqual([
      "drift.raised",
      "drift.settled",
      "session.idle",
    ]);
    const [raised, settledDrift, idle] = bodies;
    [raised, settledDrift].forEach((body) => {
      expect(Object.keys(body?.context ?? {}).toSorted()).toEqual([
        "node",
        "projectId",
        "sessionId",
      ]);
      expect(body?.event.data).toEqual({ driftKind: "stall", driftRule: "S1" });
    });
    expect(idle?.context.labels).toEqual({ owner: marker });
    expect(
      calls.filter(({ body }) => body.includes(marker)).map(({ body }) => body),
    ).toEqual([calls[2]?.body]);
  });

  it("starts, recovers and delivers through the scoped engine", async () => {
    hasHook();
    journal("idle");
    await Effect.runPromise(
      Effect.scoped(
        startWebhookEngine(input()).pipe(
          Effect.andThen(Effect.sleep(Duration.millis(150))),
        ),
      ),
    );
    expect(rows()[0]).toMatchObject({ state: "delivered" });
  });
});

/** The spec text a Node before the signing rule stored, for any variable name it accepted. */
const storedBefore = (name: string) => ({ ...spec, secretEnv: name });

const queue = (deliveryId: string) => {
  enqueueDelivery(database, {
    bodyJson: '{"sample":false}',
    deliveryId,
    eventId: "event_pinned",
    kind: "session.idle",
    now: new Date(NOW).toISOString(),
    webhookId: hookId,
  });
};

const hookError = () =>
  database.prepare("SELECT last_error_class AS error FROM webhooks").get()
    ?.error;

describe("webhook signing variable (WEBHOOK-SECRETENV)", () => {
  it.each(["HOME", "PATH", "HOOK_SECRET", "MAIA_HOOK_SECRET"])(
    "never reads %s for a webhook stored before the rule, and settles its delivery once",
    async (name) => {
      hasHook("active", storedBefore(name));
      journal("idle");
      await tick();
      clock += 24 * 60 * 60_000;
      await tick();
      expect(rows()).toEqual([
        {
          attempts: 1,
          errorClass: "secret_refused",
          kind: "session.idle",
          state: "dead",
        },
      ]);
      expect(secretReads).toEqual([]);
      expect(calls).toHaveLength(0);
      expect(hookError()).toBe("secret_refused");
    },
  );

  it("does not sign with a 31-byte value and signs with a 32-byte one", async () => {
    hasHook();
    journal("idle");
    secretValue = "k".repeat(31);
    await tick();
    expect(rows()[0]).toMatchObject({
      errorClass: "secret_unavailable",
      state: "retry",
    });
    expect(calls).toHaveLength(0);
    secretValue = "k".repeat(32);
    clock += 10 * 60_000;
    await tick();
    expect(rows()[0]).toMatchObject({ attempts: 2, state: "delivered" });
    expect(calls).toHaveLength(1);
  });

  it("counts a value's bytes, not its characters", async () => {
    hasHook();
    journal("idle");
    secretValue = "é".repeat(16);
    await tick();
    expect(rows()[0]).toMatchObject({ state: "delivered" });
    expect(secretReads).toEqual([signingVariable]);
  });

  it("signs with an allowed variable exactly as before the rule", async () => {
    hasHook();
    queue(`delivery_${"1".repeat(32)}`);
    const [claimed] = inImmediateTransaction(database, () =>
      claimDue(database, { limit: 1, now: new Date(NOW).toISOString() }),
    );
    expect(claimed).toBeDefined();
    if (claimed === undefined) return;
    const settlement = await Effect.runPromise(
      Effect.flatMap(input().services, (services) =>
        sendDelivery(services, claimed, NOW),
      ),
    );
    expect(settlement).toEqual({ kind: "delivered" });
    expect(secretReads).toEqual([signingVariable]);
    expect(calls[0]?.body).toBe('{"sample":false}');
    expect(calls[0]?.headers["maia-timestamp"]).toBe("1793700000");
    // HMAC-SHA256 of `1793700000.{"sample":false}` under the fixture key, computed outside this code.
    expect(calls[0]?.headers["maia-signature"]).toBe(
      "v1=cfe570966e27bf0cd9946d8c7285f159c7c1a13801bc41b462c178509420f049",
    );
  });
});

/** The hook's cursor after it read the whole journal, minted `ago` milliseconds back. */
const cursorFrom = (ago: number) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.now() - ago);
      return yield* input().store.reader.readPage({
        kinds: [...SOURCE_KINDS],
        limit: 100,
      });
    }).pipe(Effect.provide(TestClock.layer())),
  );

describe("a hook upgraded to version 158 with an expired cursor", () => {
  it("sends nothing for a stop it sent before the upgrade, and once for the next episode", async () => {
    database.close();
    database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(database, 157, "2026-10-01T10:00:00.000Z");
    hasHook();
    sessionEvent("session.runtime.started");
    sessionEvent("session.stopped");
    const stop = database
      .prepare(
        "SELECT event_id AS id FROM domain_events ORDER BY global_sequence DESC LIMIT 1",
      )
      .get();
    // Version 157 sent this stop's session.ended a month ago.
    enqueueDelivery(database, {
      bodyJson: "{}",
      deliveryId: `delivery_${"0".repeat(32)}`,
      eventId: String(stop?.id),
      kind: "session.ended",
      now: "2026-10-01T10:00:00.000Z",
      webhookId: hookId,
    });
    database.exec("UPDATE webhook_deliveries SET state = 'delivered'");
    const read = await cursorFrom(31 * 24 * 60 * 60 * 1000);
    if (read.result.status !== "ok") throw new Error(read.result.status);
    setCursor(database, {
      cursor: read.result.next,
      now: "2026-10-01T10:00:00.000Z",
      webhookId: hookId,
    });
    applyMigrations(database, 158, "2026-11-03T10:00:00.000Z");
    await tick();
    // The settled row aged out, and the old stop is not sent again.
    expect(calls).toEqual([]);
    expect(rows()).toEqual([]);
    sessionEvent("session.runtime.resumed");
    sessionEvent("session.stopped");
    await tick();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toMatchObject({
      event: { kind: "session.ended" },
    });
  });
});
