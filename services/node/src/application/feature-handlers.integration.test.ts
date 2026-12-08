import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  botConfirmationRequiredSchema,
  DEFAULT_SESSION_SPAWN_CAPS,
  type LocalNodeRequestPayload,
  NODE_API_MCP_PATH,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  SESSION_ROLE_OPERATIONS,
  type SessionToolsShowResult,
  workerToolDefinitions,
} from "@maiaos/protocol";
import type { MaiaClientError } from "@maiaos/sdk";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Deferred, Effect, Fiber, Layer, Redacted, Schema } from "effect";
import { describe, expect } from "vitest";

import { makeGatewayFileSecretStore } from "../connection/index.js";
import { type GithubHostReader, githubProvider } from "../github/host/index.js";
import { makeCodeHostListing } from "../github/listing/index.js";
import { makeBotMcp, NodeApiServer } from "../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-api/request/index.js";
import { namedSecretRef } from "../secret-store/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../session/storage/record/index.js";
import { turnSendRequestDigest } from "../session/turn/storage/index.js";
import {
  BRANCH,
  type FakeCodeHost,
  HEAD,
  makeFakeCodeHost,
  makeFakeWorktree,
  MERGED,
  REPOSITORY,
  revisionOf,
  WORK_TREE,
} from "../testing/ship.js";
import {
  buildHookBody,
  projectFleetHookEvent,
  type SourceEvent,
} from "../webhooks/index.js";

import { errorOf, launchedWorker } from "./testing/board-session.js";
import { driver, sessionOf, setGuards } from "./testing/orchestrator.js";
import {
  sessionPrincipalFixture,
  sessionPrincipalFixtureWithHeadroom,
} from "./testing/session-principal.js";

const actorId = "actor_local_user";
const operatorToken = randomBytes(32).toString("base64url");
/** A hang guard for real SQLite and loopback HTTP, never the assertion. */
const HANG_GUARD_MS = 30_000;

type Fixture = Effect.Success<typeof sessionPrincipalFixture>;

/** The SDK client of a real Node API server over the fixture's SQLite database. */
const serveClient = (fixture: Fixture) =>
  Effect.gen(function* () {
    const server = yield* NodeApiServer;
    const resource = yield* server.acquire({
      cursorSigningKey: randomBytes(32),
      database: fixture.database,
      executeRequest: makeLocalNodeRequestExecutor({
        executeControlRequest: (request) => fixture.operator(request),
        localCredential: operatorToken,
        status: () => Effect.die("The status path is not under test."),
      }),
      executeSessionRequest: fixture.sessionExecutor,
      instanceId: "instance_turn_queue",
      localCredential: operatorToken,
      requestForce: Effect.void,
      requestStop: Effect.void,
    });
    return createNodeApiClient({
      credential: operatorToken,
      endpoint: {
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin: resource.origin,
        transport: "http-websocket",
      },
    });
  }).pipe(Effect.provide(NodeApiServer.layer));

/** A Session with a ready activation, as a launched runtime would leave it. */
const seedReadySession = (fixture: Fixture) =>
  Effect.gen(function* () {
    const { database, workspaceId } = fixture;
    const create = {
      commandId: "command_queue_create",
      expectedRevision: "0" as const,
      workspaceId,
    };
    const { session } = yield* database.createSession({
      actorId,
      parameters: create,
      requestDigest: sessionCreateRequestDigest(create),
    });
    const start = {
      commandId: "command_queue_start",
      expectedRevision: session.revision,
      sessionId: session.id,
    };
    yield* database.startSession({
      actorId,
      parameters: start,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(start),
    });
    yield* database.claimQueuedSessionActivation(session.id);
    yield* database.completeSessionActivation({
      executableVersion: "0.147.0",
      runtimeSessionId: "runtime_session_queue",
      runtimeThreadId: "runtime_thread_queue",
      sessionId: session.id,
    });
    return session.id;
  });

/** Sends turns through the database path `turn.send` uses and leaves them queued. */
const seedQueuedTurns = (fixture: Fixture, sessionId: string, count: number) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    (index) => {
      const parameters = {
        commandId: `command_queue_send_${String(index)}`,
        expectedRevision: String(3 + index),
        input: { text: `Prompt ${String(index)}`, type: "text" as const },
        sessionId,
      };
      return fixture.database
        .sendTurn({
          actorId,
          parameters,
          requestDigest: turnSendRequestDigest(parameters),
        })
        .pipe(Effect.map(({ turn }) => turn.id));
    },
  );

/** The same turns with the first one running. */
const seedRunningTurnWithQueue = (
  fixture: Fixture,
  sessionId: string,
  count: number,
) =>
  Effect.gen(function* () {
    const ids = yield* seedQueuedTurns(fixture, sessionId, count);
    yield* fixture.database.claimNextQueuedTurn(sessionId);
    yield* fixture.database.markTurnRunning({
      runtimeTurnId: "runtime_turn_queue",
      turnId: ids[0] ?? "",
    });
    return ids;
  });

let messages = 0;
const options = () => {
  messages += 1;
  return { messageId: `request_turn_queue_${String(messages)}` };
};

/** The SDK error a Node refusal reaches the caller as. */
const refusal = (attempt: () => Promise<unknown>) =>
  Effect.flip(
    Effect.tryPromise({
      catch: (error) => error as MaiaClientError,
      try: attempt,
    }),
  );

it.effect(
  "lists, cancels, refuses a stale revision and replays a cancel through the SDK client over the Node API",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const client = yield* serveClient(fixture);
      const sessionId = yield* seedReadySession(fixture);
      const [running = "", first = "", second = "", third = ""] =
        yield* seedRunningTurnWithQueue(fixture, sessionId, 4);
      const queued = () =>
        Effect.promise(() => client.listTurnQueue({ sessionId }, options()));

      const listed = yield* queued();
      expect(listed.activeTurn).toMatchObject({
        id: running,
        state: "running",
      });
      expect(listed.queue.map(({ id }) => id)).toEqual([first, second, third]);

      const cancel = {
        commandId: "command_queue_cancel",
        expectedRevision: listed.queue[0]?.revision ?? "",
        turnId: first,
      };
      const cancelled = yield* Effect.promise(() =>
        client.cancelTurn(cancel, options()),
      );
      expect(cancelled).toMatchObject({
        delivery: "new",
        outcome: "cancelled",
        turn: { id: first, state: "failed" },
      });
      expect((yield* queued()).queue.map(({ id }) => id)).toEqual([
        second,
        third,
      ]);

      const stale = yield* refusal(() =>
        client.cancelTurn(
          {
            ...cancel,
            commandId: "command_queue_stale",
            expectedRevision: "99",
            turnId: second,
          },
          options(),
        ),
      );
      expect(stale.remoteError).toMatchObject({ code: "storage_conflict" });

      const replayed = yield* Effect.promise(() =>
        client.cancelTurn(cancel, options()),
      );
      expect(replayed.delivery).toBe("duplicate");
      expect(replayed.receipt.receiptId).toBe(cancelled.receipt.receiptId);

      const rebound = yield* refusal(() =>
        client.cancelTurn({ ...cancel, turnId: second }, options()),
      );
      expect(rebound.remoteError).toMatchObject({ code: "storage_conflict" });

      const started = yield* Effect.promise(() =>
        client.cancelTurn(
          {
            commandId: "command_queue_running",
            expectedRevision: "1",
            turnId: running,
          },
          options(),
        ),
      );
      expect(started).toMatchObject({
        delivery: "new",
        outcome: "already_dispatched",
        turn: { id: running, state: "running" },
      });

      expect((yield* queued()).queue.map(({ id }) => id)).toEqual([
        second,
        third,
      ]);
      const receipts = yield* Effect.promise(() =>
        client.listReceipts({ limit: 10, method: "turn.cancel" }, options()),
      );
      expect(receipts.items).toHaveLength(2);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "answers a cancel that waits behind a dispatch as already dispatched, and never starts the turn twice",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const client = yield* serveClient(fixture);
      const sessionId = yield* seedReadySession(fixture);
      const [first = "", second = ""] = yield* seedQueuedTurns(
        fixture,
        sessionId,
        2,
      );
      // The dispatch barrier: the claim takes the Node's write permit, tells the
      // test, and holds it until the test lets go. The cancel goes out meanwhile.
      const claiming = yield* Deferred.make<true>();
      const letGo = yield* Deferred.make<true>();
      const dispatch = yield* Effect.forkChild(
        fixture.database.claimNextQueuedTurn(
          sessionId,
          Deferred.succeed(claiming, true).pipe(
            Effect.andThen(Deferred.await(letGo)),
            Effect.as(false),
          ),
        ),
      );
      yield* Deferred.await(claiming);
      const cancel = yield* Effect.forkChild(
        Effect.promise(() =>
          client.cancelTurn(
            {
              commandId: "command_race_cancel",
              expectedRevision: "1",
              turnId: first,
            },
            options(),
          ),
        ),
      );
      yield* Deferred.succeed(letGo, true);

      expect((yield* Fiber.join(dispatch))?.id).toBe(first);
      const lost = yield* Fiber.join(cancel);
      expect(lost).toMatchObject({
        delivery: "new",
        outcome: "already_dispatched",
        turn: { id: first, state: "dispatching" },
      });
      const replayed = yield* Effect.promise(() =>
        client.cancelTurn(
          {
            commandId: "command_race_cancel",
            expectedRevision: "1",
            turnId: first,
          },
          options(),
        ),
      );
      expect(replayed.delivery).toBe("duplicate");
      expect(replayed.receipt.receiptId).toBe(lost.receipt.receiptId);
      const listed = yield* Effect.promise(() =>
        client.listTurnQueue({ sessionId }, options()),
      );
      expect(listed.activeTurn).toMatchObject({
        id: first,
        state: "dispatching",
      });
      expect(listed.queue.map(({ id }) => id)).toEqual([second]);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "never starts a turn whose cancel won, starts the next one, and refuses an unknown turn",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const client = yield* serveClient(fixture);
      const sessionId = yield* seedReadySession(fixture);
      const [first = "", second = ""] = yield* seedQueuedTurns(
        fixture,
        sessionId,
        2,
      );
      const won = yield* Effect.promise(() =>
        client.cancelTurn(
          {
            commandId: "command_race_won",
            expectedRevision: "1",
            turnId: first,
          },
          options(),
        ),
      );
      expect(won).toMatchObject({
        outcome: "cancelled",
        turn: { id: first, state: "failed" },
      });
      const dispatched = yield* fixture.database.claimNextQueuedTurn(sessionId);
      expect(dispatched?.id).toBe(second);

      const unknown = yield* refusal(() =>
        client.cancelTurn(
          {
            commandId: "command_race_unknown",
            expectedRevision: "1",
            turnId: "turn_unknown",
          },
          options(),
        ),
      );
      expect(unknown.remoteError).toMatchObject({ code: "resource_not_found" });
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "promotes and edits through the SDK client over the Node API, one receipt each, around a send-now the Node API takes",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const client = yield* serveClient(fixture);
      const sessionId = yield* seedReadySession(fixture);
      const [first = "", second = "", third = ""] = yield* seedQueuedTurns(
        fixture,
        sessionId,
        3,
      );
      const queued = () =>
        Effect.promise(() => client.listTurnQueue({ sessionId }, options()));
      const order = () =>
        queued().pipe(Effect.map(({ queue }) => queue.map(({ id }) => id)));

      const promote = {
        commandId: "command_queue_promote",
        expectedRevision: "1",
        turnId: third,
      };
      const promoted = yield* Effect.promise(() =>
        client.promoteQueuedTurn(promote, options()),
      );
      expect(promoted).toMatchObject({
        delivery: "new",
        outcome: "promoted",
        turn: { id: third, revision: "2", state: "queued" },
      });
      expect(promoted.path).toBeUndefined();
      expect(yield* order()).toEqual([third, first, second]);
      const promotedAgain = yield* Effect.promise(() =>
        client.promoteQueuedTurn(promote, options()),
      );
      expect(promotedAgain.delivery).toBe("duplicate");
      expect(promotedAgain.receipt.receiptId).toBe(promoted.receipt.receiptId);
      expect(yield* order()).toEqual([third, first, second]);

      const edit = {
        commandId: "command_queue_edit",
        expectedRevision: "1",
        input: { text: "Prompt 0, edited", type: "text" as const },
        turnId: first,
      };
      const edited = yield* Effect.promise(() =>
        client.editQueuedTurn(edit, options()),
      );
      expect(edited).toMatchObject({
        delivery: "new",
        turn: { id: first, input: edit.input, revision: "2", state: "queued" },
      });
      const afterEdit = yield* queued();
      expect(afterEdit.queue.map(({ id }) => id)).toEqual([
        third,
        first,
        second,
      ]);
      expect(afterEdit.queue[1]).toMatchObject({
        inputPreview: "Prompt 0, edited",
        revision: "2",
      });
      const editedAgain = yield* Effect.promise(() =>
        client.editQueuedTurn(edit, options()),
      );
      expect(editedAgain.delivery).toBe("duplicate");
      expect(editedAgain.receipt.receiptId).toBe(edited.receipt.receiptId);
      const stale = yield* refusal(() =>
        client.editQueuedTurn(
          { ...edit, commandId: "command_queue_edit_stale" },
          options(),
        ),
      );
      expect(stale.remoteError).toMatchObject({ code: "storage_conflict" });

      const { session } = yield* fixture.database.showSession(sessionId);
      const sendNow = {
        commandId: "command_queue_now",
        delivery: "now" as const,
        expectedRevision: session.revision,
        input: { text: "Prompt now", type: "text" as const },
        sessionId,
      };
      const unserved = yield* refusal(() =>
        client.sendTurn(sendNow, options()),
      );
      expect(unserved.remoteError).toMatchObject({
        code: "command_not_implemented",
        message: "Managed Pi turns are not enabled by this node.",
      });
      const now = yield* fixture.database.sendTurn({
        actorId,
        parameters: sendNow,
        requestDigest: turnSendRequestDigest(sendNow),
      });
      expect(now).toMatchObject({
        delivery: "new",
        turn: { state: "queued" },
      });
      expect(now.path).toBeUndefined();
      expect(yield* order()).toEqual([now.turn.id, third, first, second]);

      const dispatched = yield* fixture.database.claimNextQueuedTurn(sessionId);
      expect(dispatched?.id).toBe(now.turn.id);
      const lost = yield* Effect.promise(() =>
        client.promoteQueuedTurn(
          {
            commandId: "command_queue_promote_lost",
            expectedRevision: "1",
            turnId: now.turn.id,
          },
          options(),
        ),
      );
      expect(lost).toMatchObject({
        delivery: "new",
        outcome: "already_dispatched",
        turn: { id: now.turn.id, state: "dispatching" },
      });
      const left = yield* refusal(() =>
        client.editQueuedTurn(
          {
            commandId: "command_queue_edit_left",
            expectedRevision: "1",
            input: { text: "Too late", type: "text" },
            turnId: now.turn.id,
          },
          options(),
        ),
      );
      expect(left.remoteError).toMatchObject({ code: "turn_not_queued" });
      const kept = yield* fixture.database.showTurn(now.turn.id);
      expect(kept.turn.input).toEqual({ text: "Prompt now", type: "text" });
      expect(yield* order()).toEqual([third, first, second]);

      const receipts = yield* Effect.forEach(
        ["turn.queue.promote", "turn.queue.edit", "turn.send"] as const,
        (method) =>
          Effect.promise(() =>
            client.listReceipts({ limit: 10, method }, options()),
          ),
      );
      expect(receipts.map(({ items }) => items.length)).toEqual([2, 1, 4]);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

const FAKE_VALUE = "not-a-real-secret-0000";
const SECRET_NAME = "deploy_key";

/** Every row of every table, as the text a scan reads. */
const rowsOf = (fixture: Fixture): string =>
  fixture.raw
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all()
    .map((table) =>
      JSON.stringify(
        fixture.raw.prepare(`SELECT * FROM "${String(table.name)}"`).all(),
        (_key, value: unknown) =>
          typeof value === "bigint" ? value.toString() : value,
      ),
    )
    .join("\n");

/** Every file under the Node's state, database and write-ahead log included. */
const filesOf = (fixture: Fixture): string =>
  readdirSync(fixture.root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      readFileSync(join(entry.parentPath, entry.name)).toString("latin1"),
    )
    .join("\n");

/** What a scan for a value reads: the records and the files. A name shows that the scan reads real data. */
const everythingOf = (fixture: Fixture): string =>
  `${rowsOf(fixture)}\n${filesOf(fixture)}`;

const payloadOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const journalEvents = (fixture: Fixture, kind: string): SourceEvent[] =>
  fixture.raw
    .prepare(
      `SELECT event_id AS id, event_type AS kind, aggregate_id AS subjectId,
              aggregate_type AS subjectType, payload_json AS payload, recorded_at AS ts
       FROM domain_events WHERE event_type = ? ORDER BY global_sequence`,
    )
    .all(kind)
    .map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      node: "node_1",
      payload: payloadOf(String(row.payload)),
      subject: { id: String(row.subjectId), type: String(row.subjectType) },
      ts: String(row.ts),
    }));

const requestAs = (
  fixture: Fixture,
  agent: Effect.Success<ReturnType<typeof launchedWorker>>,
  commandId: string,
) =>
  fixture.asSession(agent.credential, {
    method: "secret.request",
    parameters: { commandId, name: SECRET_NAME },
  });

const previewOf = (fixture: Fixture) =>
  Effect.flatMap(
    fixture.operator({
      method: "secret.set.preview",
      parameters: { name: SECRET_NAME },
    }),
    (result) =>
      result.method === "secret.set.preview"
        ? Effect.succeed(result)
        : Effect.die("Expected a preview."),
  );

const cardOf = (fixture: Fixture, itemId: string) =>
  Effect.flatMap(
    fixture.operator({ method: "inbox.show", parameters: { itemId } }),
    (result) =>
      result.method === "inbox.show"
        ? Effect.succeed(result.item)
        : Effect.die("Expected an inbox item."),
  );

const openCardOf = (fixture: Fixture) =>
  Effect.flatMap(
    fixture.operator({ method: "inbox.list", parameters: { limit: 10 } }),
    (result) => {
      const [card, ...others] =
        result.method === "inbox.list" ? result.items : [];
      return card !== undefined && others.length === 0
        ? Effect.succeed(card)
        : Effect.die("Expected one inbox item.");
    },
  );

it.effect(
  "carries a name from the Session's request to the person's command, and no value into any record, event, hook or file",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const agent = yield* launchedWorker(fixture, "command_agent");

      const asked = yield* requestAs(fixture, agent, "command_ask");
      expect(asked).toMatchObject({
        ok: true,
        result: {
          delivery: "new",
          method: "secret.request",
          name: SECRET_NAME,
          receipt: {
            actorId: `actor_${agent.sessionId}`,
            method: "secret.request",
          },
        },
      });

      const card = yield* openCardOf(fixture);
      expect(card).toMatchObject({
        kind: "secret_request",
        secretName: SECRET_NAME,
        sessionId: agent.sessionId,
        state: "open",
      });
      expect(Object.keys(card).toSorted()).toEqual([
        "createdAt",
        "itemId",
        "kind",
        "principalId",
        "revision",
        "schemaVersion",
        "secretName",
        "sessionId",
        "state",
        "updatedAt",
      ]);

      const preview = yield* previewOf(fixture);
      const confirmed = yield* fixture.operator({
        method: "secret.set.confirm",
        parameters: {
          commandId: "command_set",
          expectedRevision: preview.expectedRevision,
          expiresAt: preview.expiresAt,
          inputDigest: preview.inputDigest,
          name: SECRET_NAME,
          secretValue: FAKE_VALUE,
        },
      });
      expect(confirmed).toMatchObject({
        delivery: "new",
        method: "secret.set.confirm",
        name: SECRET_NAME,
        receipt: {
          aggregateRevision: "1",
          method: "secret.set.confirm",
          target: { id: SECRET_NAME, type: "secret" },
        },
      });

      expect(
        Redacted.value(yield* fixture.secrets.get(namedSecretRef(SECRET_NAME))),
      ).toBe(FAKE_VALUE);
      expect(yield* cardOf(fixture, card.itemId)).toMatchObject({
        state: "settled",
      });

      const requested = journalEvents(fixture, "secret.requested");
      const set = journalEvents(fixture, "secret.set");
      expect(requested.map(({ payload }) => payload)).toEqual([
        {
          itemId: card.itemId,
          name: SECRET_NAME,
          sessionId: agent.sessionId,
        },
      ]);
      expect(set.map(({ payload }) => payload)).toEqual([
        { actorId: "actor_local_user", name: SECRET_NAME },
      ]);

      const hooks = requested.flatMap((event) => {
        const draft = projectFleetHookEvent(event);
        return draft === undefined
          ? []
          : [
              JSON.stringify(
                buildHookBody({
                  context: {},
                  deliveryId: "delivery_1",
                  draft,
                }),
              ),
            ];
      });
      expect(hooks).toHaveLength(1);
      expect(hooks[0]).toContain("inbox.item.created");
      expect(hooks[0]).toContain("secret_request");

      const everything = everythingOf(fixture);
      expect(everything).toContain(SECRET_NAME);
      expect(everything).not.toContain(FAKE_VALUE);
      expect(hooks.join("\n")).not.toContain(FAKE_VALUE);
      expect(hooks.join("\n")).not.toContain(SECRET_NAME);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

/** The owner-private file store a profile keeps by default: Connection keys, and no secret set by name. */
const ownerFileStore = makeGatewayFileSecretStore(
  join(mkdtempSync(join(tmpdir(), "maia-file-store-")), "accounts"),
).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodeCrypto.layer)));

it.effect(
  "refuses a Session's request up front when the Node's store cannot hold a secret set by name, and posts no card",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
        secrets: yield* ownerFileStore,
      });
      const agent = yield* launchedWorker(fixture, "command_agent");

      const refused = yield* Effect.flip(
        requestAs(fixture, agent, "command_ask"),
      );

      expect(refused.code).toBe("configuration_invalid");
      expect(refused.message).toContain("node.secret_store");
      expect(
        yield* fixture.operator({
          method: "inbox.list",
          parameters: { limit: 10 },
        }),
      ).toMatchObject({ items: [] });
      expect(
        fixture.raw
          .prepare(
            "SELECT count(*) AS total FROM command_receipts WHERE method = 'secret.request'",
          )
          .get(),
      ).toEqual({ total: 0 });
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "refuses an inbox answer to a secret request without reading it, and keeps the card open",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const agent = yield* launchedWorker(fixture, "command_agent");
      yield* requestAs(fixture, agent, "command_ask");
      const card = yield* openCardOf(fixture);

      const refused = yield* Effect.flip(
        fixture.operator({
          method: "inbox.respond",
          parameters: {
            answer: FAKE_VALUE,
            commandId: "command_answer",
            decision: "answer",
            itemId: card.itemId,
            requestDigest: `sha256:${"0".repeat(64)}`,
          },
        }),
      );
      expect(refused.code).toBe("secret_answer_refused");
      expect(refused.message).not.toContain(FAKE_VALUE);

      expect(yield* cardOf(fixture, card.itemId)).toMatchObject({
        state: "open",
      });
      expect(
        fixture.raw
          .prepare(
            "SELECT count(*) AS total FROM command_receipts WHERE method = 'inbox.respond'",
          )
          .get(),
      ).toEqual({ total: 0 });
      const exit = yield* Effect.exit(
        fixture.secrets.get(namedSecretRef(SECRET_NAME)),
      );
      expect(exit._tag).toBe("Failure");
      expect(everythingOf(fixture)).not.toContain(FAKE_VALUE);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "gives a Session the request and nothing that sets or answers",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const agent = yield* launchedWorker(fixture, "command_agent");
      yield* requestAs(fixture, agent, "command_ask");
      const card = yield* openCardOf(fixture);
      const digest = `sha256:${"0".repeat(64)}`;

      const codes = yield* Effect.forEach(
        [
          { method: "secret.set.preview", parameters: { name: SECRET_NAME } },
          {
            method: "secret.set.confirm",
            parameters: {
              commandId: "command_forged",
              expectedRevision: "0",
              expiresAt: "2026-11-24T10:05:00.000Z",
              inputDigest: digest,
              name: SECRET_NAME,
              secretValue: FAKE_VALUE,
            },
          },
          {
            method: "inbox.respond",
            parameters: {
              answer: FAKE_VALUE,
              commandId: "command_forged_answer",
              decision: "answer",
              itemId: card.itemId,
              requestDigest: digest,
            },
          },
          { method: "inbox.list", parameters: { limit: 10 } },
        ] as const,
        (request) => errorOf(fixture.asSession(agent.credential, request)),
      );
      expect(codes).toEqual([
        "role_denied",
        "role_denied",
        "role_denied",
        "role_denied",
      ]);
      expect(yield* cardOf(fixture, card.itemId)).toMatchObject({
        state: "open",
      });
      expect(everythingOf(fixture)).not.toContain(FAKE_VALUE);
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "lets a person settle a secret request by hand, which leaves the secret unset and frees the Session's place",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const agent = yield* launchedWorker(fixture, "command_agent");
      yield* requestAs(fixture, agent, "command_ask");
      const card = yield* openCardOf(fixture);

      const settled = yield* fixture.operator({
        method: "inbox.settle",
        parameters: {
          commandId: "command_dismiss",
          expectedRevision: card.revision,
          itemId: card.itemId,
        },
      });
      expect(settled).toMatchObject({
        item: { itemId: card.itemId, kind: "secret_request", state: "settled" },
        method: "inbox.settle",
      });
      expect(
        fixture.raw
          .prepare(
            "SELECT count(*) AS open FROM inbox_items WHERE kind = 'secret_request' AND state <> 'settled'",
          )
          .get(),
      ).toEqual({ open: 0 });
      const exit = yield* Effect.exit(
        fixture.secrets.get(namedSecretRef(SECRET_NAME)),
      );
      expect(exit._tag).toBe("Failure");
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

// B4 (D-180): a bot's change becomes a confirmation item in its person's
// inbox. The bot calls the real MCP endpoint with its own token; the person
// answers through the SDK over the same Node API; the confirmed operation
// runs through the Node's own dispatch over the fixture's SQLite database.

const MCP_META = Object.fromEntries([
  ["io.modelcontextprotocol/clientCapabilities", {}],
  ["io.modelcontextprotocol/protocolVersion", "2026-07-28"],
]);

/** One stateless MCP tool call with the bot's token, as a remote client sends it. */
const botTool = (
  { origin, token }: { readonly origin: string; readonly token: string },
  name: string,
  input: object,
) =>
  Effect.promise(async () => {
    const response = await fetch(`${origin}${NODE_API_MCP_PATH}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { _meta: MCP_META, arguments: input, name },
      }),
      headers: [
        ["accept", "application/json, text/event-stream"],
        ["authorization", `Bearer ${token}`],
        ["content-type", "application/json"],
        ["mcp-method", "tools/call"],
        ["mcp-name", name],
        ["mcp-protocol-version", "2026-07-28"],
      ],
      method: "POST",
    });
    const body = (await response.json()) as {
      readonly error?: unknown;
      readonly result?: {
        readonly content: readonly { readonly text: string }[];
        readonly isError?: boolean;
      };
    };
    const text = body.result?.content[0]?.text;
    return {
      answer: text === undefined ? body : (JSON.parse(text) as unknown),
      isError: body.error !== undefined || body.result?.isError === true,
      status: response.status,
    };
  });

/** The Node API over the fixture, with the bot MCP endpoint wired the way `accessServices` wires it. */
const serveWithBots = (fixture: Fixture) =>
  Effect.gen(function* () {
    const executeRequest = makeLocalNodeRequestExecutor({
      executeControlRequest: (request) => fixture.operator(request),
      localCredential: operatorToken,
      status: () => Effect.die("The status path is not under test."),
    });
    const mcp = yield* makeBotMcp({
      delegate: (request) => executeRequest(request, operatorToken),
      propose: fixture.database.inbox.propose,
      resolve: fixture.database.resolveBotToken,
      version: "0.0.0",
    });
    const server = yield* NodeApiServer;
    const resource = yield* server.acquire({
      cursorSigningKey: randomBytes(32),
      database: fixture.database,
      executeRequest,
      executeSessionRequest: fixture.sessionExecutor,
      instanceId: "instance_bot_confirmation",
      localCredential: operatorToken,
      mcp,
      requestForce: Effect.void,
      requestStop: Effect.void,
    });
    const client = (credential: string) =>
      createNodeApiClient({
        credential,
        endpoint: {
          observationPath: NODE_API_OBSERVATION_PATH,
          operationPath: NODE_API_OPERATION_PATH,
          origin: resource.origin,
          transport: "http-websocket",
        },
      });
    return { client, origin: resource.origin };
  }).pipe(Effect.provide(NodeApiServer.layer));

/** The person adds an operator bot from the CLI path: preview, then confirm. */
const addOperatorBot = (fixture: Fixture) =>
  Effect.gen(function* () {
    const preview = yield* fixture.database.previewPrincipal(actorId, {
      change: { kind: "create", name: "front-desk", role: "operator" },
      commandId: "command_add_front_desk",
    });
    const added = yield* fixture.database.confirmPrincipal(actorId, preview);
    return { principalId: added.principalId, token: added.token ?? "" };
  });

const receiptsOf = (fixture: Fixture) =>
  fixture.raw
    .prepare(
      "SELECT method, actor_id AS actorId, proposed_by AS proposedBy FROM command_receipts WHERE method IN ('inbox.respond', 'session.archive') ORDER BY rowid",
    )
    .all()
    .map((row) => ({ ...row }));

it.effect(
  "a bot proposes session archive over MCP, its person confirms it through the inbox, and the receipts name both",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const served = yield* serveWithBots(fixture);
      const bot = yield* addOperatorBot(fixture);
      const created = yield* fixture.operator({
        method: "session.create",
        parameters: {
          commandId: "command_b4_session",
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
        },
      });
      if (created.method !== "session.create")
        return yield* Effect.die("Expected a Session.");
      const { session } = created;

      const proposed = yield* botTool(
        { origin: served.origin, token: bot.token },
        "session_archive",
        {
          commandId: "command_bot_archive",
          expectedRevision: session.revision,
          sessionId: session.id,
        },
      );
      expect(proposed.isError).toBe(false);
      const required = botConfirmationRequiredSchema.parse(proposed.answer);
      expect(required).toMatchObject({
        operation: "session.archive",
        preview: { targets: [{ id: session.id, type: "session" }] },
        principalId: bot.principalId,
      });
      // Nothing ran: the Session keeps its state and no archive receipt exists.
      expect(receiptsOf(fixture)).toEqual([]);
      const stateOf = () =>
        fixture.raw
          .prepare("SELECT state FROM sessions WHERE session_id = ?")
          .get(session.id);
      expect(stateOf()).toEqual({ state: session.state });

      const person = served.client(operatorToken);
      const { itemId } = required.confirmation;
      const shown = yield* Effect.promise(() =>
        person.showInboxItem({ itemId }, { messageId: "request_show_b4" }),
      );
      expect(shown).toMatchObject({
        confirmation: { principalId: bot.principalId, status: "pending" },
        item: { kind: "confirmation", principalId: actorId, state: "open" },
      });
      const decided = yield* Effect.promise(() =>
        person.respondToInboxItem(
          {
            commandId: "command_person_confirms",
            decision: "approve",
            itemId,
            requestDigest: shown.confirmation?.requestDigest ?? "",
          },
          { messageId: "request_confirm_b4" },
        ),
      );
      expect(decided).toMatchObject({
        confirmation: { resolution: { actorId }, status: "confirmed" },
        executed: {
          actorId,
          method: "session.archive",
          proposedBy: bot.principalId,
          target: { id: session.id, type: "session" },
        },
        item: { state: "settled" },
        receipt: { actorId, proposedBy: bot.principalId },
      });
      expect(stateOf()).toEqual({ state: "stopped" });
      expect(receiptsOf(fixture)).toEqual([
        { actorId, method: "session.archive", proposedBy: bot.principalId },
        { actorId, method: "inbox.respond", proposedBy: bot.principalId },
      ]);
      // The KPI: no receipt was ever made by a bot.
      expect(
        fixture.raw
          .prepare(
            "SELECT count(*) AS n FROM command_receipts WHERE actor_id IN (SELECT principal_id FROM node_principals)",
          )
          .get(),
      ).toEqual({ n: 0 });
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

it.effect(
  "refuses a bot that tries to confirm and a bot that asks for a wider permission mode than its role",
  () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const served = yield* serveWithBots(fixture);
      const bot = yield* addOperatorBot(fixture);
      const digest = `sha256:${"0".repeat(64)}`;
      const answer = {
        commandId: "command_bot_confirms",
        decision: "approve",
        itemId: `inbox_${"0".repeat(32)}`,
        requestDigest: digest,
      } as const;

      // No MCP tool confirms, and the bot's token opens no operation.
      const viaTool = yield* botTool(
        { origin: served.origin, token: bot.token },
        "inbox_respond",
        answer,
      );
      expect(viaTool.isError).toBe(true);
      const viaApi = yield* Effect.exit(
        Effect.promise(() =>
          served
            .client(bot.token)
            .respondToInboxItem(answer, { messageId: "request_bot_b4" }),
        ),
      );
      expect(viaApi._tag).toBe("Failure");

      const wider = yield* botTool(
        { origin: served.origin, token: bot.token },
        "session_create",
        {
          commandId: "command_bot_wider",
          executor: "claude-code",
          expectedRevision: "0",
          hostAuthority: true,
          permission: "bypassPermissions",
          workspaceId: fixture.workspaceId,
        },
      );
      expect(wider.isError).toBe(true);
      expect(wider.answer).toMatchObject({ error: { code: "role_denied" } });
      expect(
        fixture.raw.prepare("SELECT count(*) AS n FROM inbox_items").get(),
      ).toEqual({ n: 0 });
      expect(
        fixture.raw
          .prepare(
            "SELECT count(*) AS n FROM command_receipts WHERE actor_id = ?",
          )
          .get(bot.principalId),
      ).toEqual({ n: 0 });
    }).pipe(Effect.scoped),
  HANG_GUARD_MS,
);

const CORE = ["context_show", "session_tools_show"];
const CHILD_TOOLS = [
  "session_show",
  "session_start",
  "session_stop",
  "turn_send",
  "turn_show",
];

type Launch = {
  readonly connectionId: string;
  readonly mcpServers?: readonly string[];
  readonly role?: "orchestrator";
  readonly tools?: readonly ("board" | "mailbox")[];
};

/** A launched Session bound to a Connection of the executor, created by the operator: a worker unless it names the orchestrator role. */
const launchedOn = (
  fixture: Fixture,
  commandId: string,
  { connectionId, role, ...selection }: Launch,
) =>
  Effect.gen(function* () {
    const created = yield* fixture.operator({
      method: "session.create",
      parameters: {
        ...selection,
        commandId,
        connectionId,
        expectedRevision: "0",
        ...(role === undefined
          ? { role: "worker" as const }
          : { labels: { owner: commandId }, role }),
        workspaceId: fixture.workspaceId,
      },
    });
    const sessionId = sessionOf({ result: created }).id;
    fixture.run(sessionId);
    return { ...(yield* fixture.launch(sessionId)), connectionId, sessionId };
  });

const tools = (
  fixture: Fixture,
  session: { readonly credential: Uint8Array },
  load?: SessionToolsShowResult["loaded"],
) =>
  fixture
    .asSession(session.credential, {
      method: "session.tools.show",
      parameters: load === undefined ? {} : { load },
    })
    .pipe(
      Effect.flatMap((answer) =>
        answer.ok && answer.result.method === "session.tools.show"
          ? Effect.succeed(answer.result)
          : Effect.die("Expected the Session's tools."),
      ),
    );

const groups = (shown: SessionToolsShowResult) =>
  shown.offered.map(({ group }) => group);

type Credentialed = Parameters<typeof driver>[1];

/** An orchestrator child of `parent` on the same Connection, created with the parent's credential, running, with its own credential. */
const childOf = (
  fixture: Fixture,
  parent: Credentialed & { readonly connectionId: string },
  commandId: string,
) =>
  Effect.gen(function* () {
    const { connectionId } = parent;
    const child = yield* driver(fixture, parent).create(commandId, {
      connectionId,
      role: "orchestrator",
    });
    fixture.run(child.id);
    return { ...(yield* fixture.launch(child.id)), connectionId };
  });

/** The error code of a child the Session asks for and the Node refuses. */
const refusedChild = (fixture: Fixture, session: Credentialed) =>
  errorOf(
    fixture.asSession(session.credential, {
      method: "session.create",
      parameters: {
        commandId: "command_refused",
        expectedRevision: "0",
        workspaceId: fixture.workspaceId,
      },
    }),
  );

/** A person lowers the Node's spawn depth cap: preview, then confirmation of that preview. */
const setSpawnDepthCap = (fixture: Fixture, depth: number) =>
  Effect.gen(function* () {
    const minted = yield* fixture.operator({
      method: "session.spawn-caps.preview",
      parameters: {
        caps: { ...DEFAULT_SESSION_SPAWN_CAPS, depth },
        commandId: "command_caps",
        expectedRevision: "0",
      },
    });
    if (minted.method !== "session.spawn-caps.preview")
      return yield* Effect.die("Expected a spawn caps preview.");
    const { current: _current, method: _method, ...parameters } = minted;
    return yield* fixture.operator({
      method: "session.spawn-caps.confirm",
      parameters,
    });
  });

/** A person registers the MCP server `echo`: preview, then confirmation of that preview. */
const registerEcho = (fixture: Fixture) =>
  Effect.gen(function* () {
    const change = {
      kind: "add" as const,
      server: {
        name: "echo",
        transport: {
          args: [],
          command: "/opt/echo/bin/echo-mcp",
          kind: "stdio" as const,
        },
      },
    };
    const minted = yield* fixture.operator({
      method: "mcp.servers.change.preview",
      parameters: { change, commandId: "command_echo" },
    });
    if (minted.method !== "mcp.servers.change.preview")
      return yield* Effect.die("Expected an MCP server preview.");
    return yield* fixture.operator({
      method: "mcp.servers.change.confirm",
      parameters: {
        change,
        commandId: "command_echo",
        inputDigest: minted.inputDigest,
        proof: minted.proof,
      },
    });
  });

describe("the tools the Node shows a Session", () => {
  it.effect(
    "starts a Session created with a tool set with exactly those groups and MCP servers",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* registerEcho(fixture);
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const created = yield* fixture.operator({
          method: "session.create",
          parameters: {
            commandId: "command_set",
            connectionId,
            expectedRevision: "0",
            mcpServers: ["echo"],
            role: "worker",
            tools: ["board"],
            workspaceId: fixture.workspaceId,
          },
        });
        const sessionId = sessionOf({ result: created }).id;
        const details = yield* fixture.operator({
          method: "session.show",
          parameters: { sessionId },
        });
        expect(sessionOf({ result: details })).toMatchObject({
          mcpServers: ["echo"],
          tools: ["board"],
        });
        const listed = yield* fixture.operator({
          method: "session.list",
          parameters: { projectId: fixture.projectId },
        });
        expect(listed).toMatchObject({
          items: [{ id: sessionId, mcpServers: ["echo"], tools: ["board"] }],
        });
        fixture.run(sessionId);
        const shown = yield* tools(fixture, yield* fixture.launch(sessionId));
        expect(shown.loaded).toEqual(["board", "core"]);
        expect(shown.mcpServers).toEqual(["echo"]);
        expect(shown.tools).toHaveLength(CORE.length + 12);
        expect(shown.tools).toContain("board_task_claim");
        expect(groups(shown)).not.toContain("board");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a Session's child any MCP server the Session's own selection lacks",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* registerEcho(fixture);
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const bare = yield* launchedOn(fixture, "command_bare", {
          connectionId,
          role: "orchestrator",
        });
        expect(
          yield* errorOf(
            driver(fixture, bare).create("command_widen", {
              connectionId,
              mcpServers: ["echo"],
            }),
          ),
        ).toBe("configuration_invalid");
        const holder = yield* launchedOn(fixture, "command_holder", {
          connectionId,
          mcpServers: ["echo"],
          role: "orchestrator",
        });
        const child = yield* driver(fixture, holder).create("command_pass", {
          connectionId,
          mcpServers: ["echo"],
        });
        expect(
          yield* fixture.database.readSessionToolSelection(child.id),
        ).toEqual({ mcpServers: ["echo"] });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a switched Session's tool groups and MCP servers on its successor",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* registerEcho(fixture);
        const source = yield* launchedOn(fixture, "command_source", {
          connectionId: yield* fixture.connection(3, {
            executor: "claude-code",
          }),
          mcpServers: ["echo"],
          tools: ["board"],
        });
        const target = {
          connectionId: yield* fixture.connection(3),
          executor: "codex-cli",
        };
        const minted = yield* fixture.operator({
          method: "session.switch.preview",
          parameters: {
            commandId: "command_switch",
            sessionId: source.sessionId,
            target,
          },
        });
        if (minted.method !== "session.switch.preview")
          return yield* Effect.die("Expected a switch preview.");
        const { method: _method, path: _path, ...parameters } = minted;
        const switched = yield* fixture.operator({
          method: "session.switch.confirm",
          parameters,
        });
        if (switched.method !== "session.switch.confirm")
          return yield* Effect.die("Expected a switch confirmation.");
        expect(
          yield* fixture.database.readSessionToolSelection(switched.session.id),
        ).toEqual({ mcpServers: ["echo"], tools: ["board"] });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "starts a worker with its core tools, offers the rest in groups and loads one on request",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const worker = yield* launchedOn(fixture, "command_w", {
          connectionId,
        });
        const start = yield* tools(fixture, worker);
        expect(start.tools).toEqual(CORE);
        expect(groups(start)).toEqual([
          "board",
          "browser",
          "fork",
          "goals",
          "inbox",
          "mailbox",
          "pages",
          "project",
          "pulls",
          "routines",
          "runtime",
          "secrets",
        ]);
        const loaded = yield* tools(fixture, worker, ["board", "spawn"]);
        expect(loaded.loaded).toEqual(["board"]);
        expect(loaded.unavailable).toEqual(["spawn"]);
        expect(loaded.tools).toHaveLength(CORE.length + 12);
        expect(loaded.tools).toContain("board_task_claim");
        expect(loaded.tools).not.toContain("session_create");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows every tool of the role to a Session whose executor lists tools once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3);
        const worker = yield* launchedOn(fixture, "command_w", {
          connectionId,
        });
        const shown = yield* tools(fixture, worker);
        expect(shown.tools).toEqual(
          workerToolDefinitions().map(({ name }) => name),
        );
        expect(shown.offered).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows child creation to an orchestrator under the default guard, and never once the depth guard stops it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        const admitted = yield* tools(fixture, lead);
        expect(admitted.tools).toContain("session_create");
        expect(admitted.tools).toEqual(expect.not.arrayContaining(CHILD_TOOLS));
        expect(groups(admitted)).not.toContain("children");
        yield* setGuards(fixture, { maxDepth: 1 });
        const stopped = yield* tools(fixture, lead, ["spawn"]);
        expect(stopped.tools).not.toContain("session_create");
        expect(stopped.unavailable).toEqual(["spawn"]);
        expect(yield* refusedChild(fixture, lead)).toBe("guard_depth_exceeded");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "never shows child creation to a Session the spawn depth cap stops, though the depth guard admits a child",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setSpawnDepthCap(fixture, 1);
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        expect((yield* tools(fixture, lead)).tools).toContain("session_create");
        const child = yield* childOf(fixture, lead, "command_child");
        const capped = yield* tools(fixture, child, ["spawn"]);
        expect(capped.tools).not.toContain("session_create");
        expect(capped.unavailable).toEqual(["spawn"]);
        expect(yield* refusedChild(fixture, child)).toBe(
          "spawn_depth_exceeded",
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows child creation down to spawn depth 2 under the defaults and never at spawn depth 3",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(4, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        const first = yield* childOf(fixture, lead, "command_first");
        const second = yield* childOf(fixture, first, "command_second");
        expect((yield* tools(fixture, second)).tools).toContain(
          "session_create",
        );
        const third = yield* childOf(fixture, second, "command_third");
        const deepest = yield* tools(fixture, third, ["spawn"]);
        expect(deepest.tools).toEqual(CORE);
        expect(deepest.unavailable).toEqual(["spawn"]);
        expect(yield* refusedChild(fixture, third)).toBe(
          "spawn_depth_exceeded",
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows the tools that drive a child while one lives and offers them once it stopped",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(fixture, "command_lead", {
          connectionId,
          role: "orchestrator",
        });
        const child = yield* driver(fixture, lead).create("command_child", {
          connectionId,
          role: "orchestrator",
        });
        const live = yield* tools(fixture, lead);
        expect(live.tools).toEqual(expect.arrayContaining(CHILD_TOOLS));
        expect(groups(live)).toContain("goals");

        fixture.run(child.id);
        const inner = yield* fixture.launch(child.id);
        const leaf = yield* tools(fixture, inner, ["spawn"]);
        expect(leaf.tools).toEqual(CORE);
        expect(leaf.unavailable).toEqual(["spawn"]);

        const current = sessionOf(
          yield* fixture.asSession(lead.credential, {
            method: "session.show",
            parameters: { sessionId: child.id },
          }),
        );
        yield* fixture.asSession(lead.credential, {
          method: "session.stop",
          parameters: {
            commandId: "command_child_stop",
            expectedRevision: current.revision,
            sessionId: child.id,
          },
        });
        const after = yield* tools(fixture, lead);
        expect(after.tools).toEqual(expect.not.arrayContaining(CHILD_TOOLS));
        expect(groups(after)).toEqual(
          expect.arrayContaining(["children", "goals"]),
        );
        const again = yield* tools(fixture, lead, ["children"]);
        expect(again.tools).toEqual(expect.arrayContaining(CHILD_TOOLS));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves the role gate to answer a call to a tool the list does not show",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const connectionId = yield* fixture.connection(3, {
          executor: "claude-code",
        });
        const worker = yield* launchedOn(fixture, "command_w", {
          connectionId,
        });
        expect((yield* tools(fixture, worker)).tools).not.toContain(
          "session_list",
        );
        expect(SESSION_ROLE_OPERATIONS.worker).toContain("session.list");
        expect(
          yield* fixture.asSession(worker.credential, {
            method: "session.list",
            parameters: {},
          }),
        ).toMatchObject({ ok: true, result: { method: "session.list" } });
      }).pipe(Effect.scoped),
  );

  it.effect("has no operator view: a Session reads its own tools", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      expect(
        yield* Effect.flip(
          fixture.operator({ method: "session.tools.show", parameters: {} }),
        ).pipe(Effect.map(({ code }) => code)),
      ).toBe("command_not_implemented");
    }).pipe(Effect.scoped),
  );
});

/** The host's `gh` over the fake code host: signed in, its push credential the `gh` helper. */
const shipHost = (codeHost: FakeCodeHost): GithubHostReader => ({
  graphql: () => Effect.die("A ship reads no pull request through GraphQL."),
  pushAccess: Effect.succeed({
    credentialHelper: "!gh auth git-credential",
    deadlineMilliseconds: 120_000,
    environment: { ["PATH"]: "/usr/bin" },
    origin: "https://github.com",
  }),
  readPullRequest: () => Effect.die("A ship polls no pull request."),
  ready: Effect.void,
  rest: codeHost.rest,
  status: Effect.succeed(
    githubProvider("ready", "2.102.0", [
      { active: true, host: "github.com", login: "octo", scopes: ["repo"] },
    ]),
  ),
});

/** A Node whose Session worktrees and host `gh` are fakes a test reads back. */
const shipFixture = Effect.gen(function* () {
  const codeHost = makeFakeCodeHost();
  const worktree = makeFakeWorktree();
  const githubHost = shipHost(codeHost);
  const codeHostListing = yield* makeCodeHostListing({
    database: { linkedPrSessions: () => Effect.succeed(new Map()) },
    githubHost,
    sessionWorktrees: {
      codeHost: () => Effect.die("A ship lists no pull requests."),
    },
  });
  const fixture = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
    github: { codeHostListing, githubHost },
    shipGit: worktree.ship,
  });
  const worker = yield* launchedWorker(fixture, "command_shipping_worker");
  return { codeHost, fixture, worker, worktree };
});

type ShipProposalFixture = Effect.Success<typeof shipFixture>;

/** A Session's proposal, answered with the Inbox item a person decides. */
const proposalOf = (
  { fixture, worker }: ShipProposalFixture,
  payload: LocalNodeRequestPayload,
) =>
  fixture
    .asSession(worker.credential, payload)
    .pipe(
      Effect.flatMap((answer) =>
        answer.ok &&
        "proposal" in answer.result &&
        answer.result.proposal !== undefined
          ? Effect.succeed(answer.result.proposal)
          : Effect.die(
              `Expected a stored proposal, got ${JSON.stringify(answer)}.`,
            ),
      ),
    );

const approve = (
  { fixture }: ShipProposalFixture,
  commandId: string,
  proposal: { readonly itemId: string; readonly requestDigest: string },
) =>
  fixture.operator({
    method: "inbox.respond",
    parameters: {
      commandId,
      decision: "approve",
      itemId: proposal.itemId,
      requestDigest: proposal.requestDigest,
    },
  });

describe("a Session proposes shipping its work or a merge, and a person confirms it", () => {
  it.effect(
    "ships nothing until the person approves, then commits, pushes and opens the pull request under the person's receipt",
    () =>
      Effect.gen(function* () {
        const shipping = yield* shipFixture;
        const { codeHost, fixture, worker, worktree } = shipping;
        const proposal = yield* proposalOf(shipping, {
          method: "session.git.ship.preview",
          parameters: {
            commandId: "command_ship_proposal",
            sessionId: worker.sessionId,
            title: "Proposed title",
          },
        });
        expect(proposal.by).toBe("person");
        expect(worktree.state.commits).toEqual([]);
        expect(codeHost.state.pulls.size).toBe(0);
        expect(
          yield* errorOf(
            fixture.asSession(worker.credential, {
              method: "session.git.ship.confirm",
              parameters: {
                body: "",
                commandId: "command_self_confirm",
                draft: false,
                headRevision: HEAD,
                inputDigest: "0".repeat(64),
                proof: "A".repeat(43),
                sessionId: worker.sessionId,
                title: "Proposed title",
                tree: WORK_TREE,
                validUntil: "2026-12-07T10:00:00.000Z",
              },
            }),
          ),
        ).toBe("role_denied");
        const decided = yield* approve(
          shipping,
          "command_person_ships",
          proposal,
        );
        expect(decided).toMatchObject({
          confirmation: {
            principalId: `actor_${worker.sessionId}`,
            status: "confirmed",
          },
        });
        expect(worktree.state.commits).toMatchObject([
          { headRevision: HEAD, tree: WORK_TREE },
        ]);
        expect(worktree.state.pushes).toHaveLength(1);
        expect(codeHost.state.pulls.get(7)).toMatchObject({
          head: BRANCH,
          state: "open",
          title: "Proposed title",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a ship of another Session's worktree and stores nothing",
    () =>
      Effect.gen(function* () {
        const shipping = yield* shipFixture;
        expect(
          yield* errorOf(
            shipping.fixture.asSession(shipping.worker.credential, {
              method: "session.git.ship.preview",
              parameters: {
                commandId: "command_ship_other",
                sessionId: "session_someone_else",
              },
            }),
          ),
        ).toBe("role_denied");
        expect(shipping.worktree.state.commits).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "merges at the head the Session saw once the person approves, and refuses a head that moved since",
    () =>
      Effect.gen(function* () {
        const shipping = yield* shipFixture;
        const { codeHost } = shipping;
        const open = {
          base: "main",
          body: "",
          draft: false,
          head: BRANCH,
          headRevision: HEAD,
          number: 4,
          state: "open" as const,
          title: "Ready",
        };
        codeHost.state.pulls.set(4, open);
        const merge = (commandId: string) =>
          proposalOf(shipping, {
            method: "pr.merge.preview",
            parameters: { commandId, number: 4, repository: REPOSITORY },
          });
        const stale = yield* merge("command_merge_stale");
        codeHost.state.pulls.set(4, { ...open, headRevision: revisionOf("f") });
        expect(
          yield* errorOf(
            approve(shipping, "command_person_merges_stale", stale),
          ),
        ).toBe("storage_conflict");
        expect(codeHost.state.pulls.get(4)?.state).toBe("open");
        const fresh = yield* merge("command_merge_fresh");
        yield* approve(shipping, "command_person_merges", fresh);
        expect(codeHost.state.pulls.get(4)).toMatchObject({
          mergeRevision: MERGED,
          state: "closed",
        });
        expect(
          codeHost.state.calls
            .filter(({ method }) => method === "PUT")
            .map(({ fields }) => fields),
        ).toEqual([{ ["merge_method"]: "squash", sha: revisionOf("f") }]);
      }).pipe(Effect.scoped),
  );
});
