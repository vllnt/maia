import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  botConfirmationRequiredSchema,
  type LocalNodeRequestPayload,
  NODE_API_MCP_PATH,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { connectSessionNodeApiEffect } from "@maiaos/sdk/node/effect";
import {
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { describe, expect } from "vitest";

import { makeGatewayFileSecretStore } from "../../connection/index.js";
import {
  type GithubHostReader,
  githubProvider,
} from "../../github/host/index.js";
import { makeCodeHostListing } from "../../github/listing/index.js";
import { makeBotMcp, NodeApiServer } from "../../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../../runtime/node-api/request/index.js";
import { namedSecretRef } from "../../secret-store/index.js";
import { sendTurnRequest } from "../../session/turn/application/index.js";
import { turnSendRequestDigest } from "../../session/turn/storage/index.js";
import { digestSessionCredential } from "../../session-credential/index.js";
import { insertSessionLineage } from "../../session-guard/index.js";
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
} from "../../testing/seeds/index.js";
import {
  buildHookBody,
  projectFleetHookEvent,
  type SourceEvent,
} from "../../webhooks/index.js";
import { errorOf, launchedWorker } from "../testing/board-session.js";
import {
  bearer,
  callOverHttp,
  seedListedSessions,
  serve,
} from "../testing/session-http.js";
import {
  sessionPrincipalFixture,
  sessionPrincipalFixtureWithHeadroom,
} from "../testing/session-principal.js";
import {
  actorId,
  type Fixture,
  HANG_GUARD_MS,
  operatorToken,
  options,
  refusal,
  seedQueuedTurns,
  seedReadySession,
  seedRunningTurnWithQueue,
  serveClient,
} from "../testing/session-turn-fixture.js";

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

/** The host's `gh` over the fake code host: signed in, its push credential the `gh` helper. */
const shipHost = (codeHost: FakeCodeHost): GithubHostReader => ({
  checks: {
    headChecks: () => Effect.die("A ship reads no checks."),
    readLog: () => Effect.die("A ship reads no check log."),
    rerun: () => Effect.die("A ship reruns no check."),
  },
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
    "merges at the head the Session saw once the person approves, and refuses a head or a base that moved since",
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
        const moved = { ...open, headRevision: revisionOf("f") };
        const retargeted = yield* merge("command_merge_retargeted");
        codeHost.state.pulls.set(4, { ...moved, base: "release" });
        expect(
          yield* errorOf(
            approve(shipping, "command_person_merges_retargeted", retargeted),
          ),
        ).toBe("storage_conflict");
        codeHost.state.pulls.set(4, moved);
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

// A person's Session triage reaches the Session handler, and a Session's own list never sees it.

const TRIAGE_UNTIL = "2099-01-01T00:00:00.000Z";

type TriageServed = Effect.Success<typeof serve>;

const personCall = (
  { origin }: TriageServed,
  method: string,
  parameters: object,
): Effect.Effect<Record<string, unknown>> =>
  callOverHttp(origin, [bearer], { method, parameters }).pipe(
    Effect.flatMap((payload) =>
      payload.ok
        ? Effect.succeed(payload.result as Record<string, unknown>)
        : Effect.die(`${method} failed: ${JSON.stringify(payload)}`),
    ),
  );

const personList = (served: TriageServed, parameters: object = {}) =>
  personCall(served, "session.list", parameters).pipe(
    Effect.map((result) =>
      (
        result.items as readonly {
          id: string;
          snoozedUntil?: string;
          unread?: boolean;
        }[]
      ).map(({ id, snoozedUntil, unread }) => ({ id, snoozedUntil, unread })),
    ),
  );

const sessionRevision = ({ fixture }: TriageServed, sessionId: string) =>
  fixture.raw
    .prepare("SELECT revision FROM sessions WHERE session_id = ?")
    .get(sessionId)?.revision;

it.effect(
  "a person snoozes, reads and unsnoozes a Session over the Node API, and its revision stays",
  () =>
    Effect.gen(function* () {
      const served = yield* serve;
      seedListedSessions(served.fixture);
      const before = sessionRevision(served, "session_beta");

      const snoozed = yield* personCall(served, "session.snooze.set", {
        commandId: "command_snooze",
        sessionId: "session_beta",
        until: TRIAGE_UNTIL,
      });
      expect(snoozed).toMatchObject({
        delivery: "new",
        method: "session.snooze.set",
        receipt: { target: { id: "session_beta", type: "session" } },
        triage: { sessionId: "session_beta", snoozedUntil: TRIAGE_UNTIL },
      });
      const only = { snoozed: true };
      expect(yield* personList(served, only)).toEqual([
        { id: "session_beta", snoozedUntil: TRIAGE_UNTIL, unread: false },
      ]);

      const shown = yield* personCall(served, "session.show", {
        sessionId: "session_beta",
      });
      expect(shown.session).toMatchObject({
        snoozedUntil: TRIAGE_UNTIL,
        unread: false,
      });

      const read = yield* personCall(served, "session.read.mark", {
        commandId: "command_read",
        sessionId: "session_beta",
      });
      expect(read).toMatchObject({ triage: { unread: false } });

      yield* personCall(served, "session.snooze.clear", {
        commandId: "command_unsnooze",
        sessionId: "session_beta",
      });
      expect(yield* personList(served, only)).toEqual([]);
      expect(sessionRevision(served, "session_beta")).toBe(before);
      expect(
        served.fixture.raw
          .prepare(
            `SELECT event_type AS type FROM domain_events
            WHERE aggregate_type = 'session-triage' ORDER BY global_sequence`,
          )
          .all()
          .map(({ type }) => type),
      ).toEqual([
        "session.snooze.changed",
        "session.read.marked",
        "session.snooze.changed",
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a Session's own list keeps a Session the person snoozed and carries no triage",
  () =>
    Effect.gen(function* () {
      const served = yield* serve;
      const { fixture, origin } = served;
      seedListedSessions(fixture);
      yield* personCall(served, "session.snooze.set", {
        commandId: "command_snooze",
        sessionId: "session_alpha_second",
        until: TRIAGE_UNTIL,
      });
      insertSessionLineage(fixture.raw, "session_alpha", {
        depth: 1,
        role: "worker",
      });
      fixture.run("session_alpha");
      const credential = new Uint8Array(32).fill(42);
      yield* fixture.database.issueSessionCredential({
        credentialDigest: digestSessionCredential(credential),
        credentialId: `credential_${"a".repeat(32)}`,
        expiresAt: "2099-01-01T00:00:00.000Z",
        sessionId: "session_alpha",
      });
      const { client } = yield* connectSessionNodeApiEffect({
        credential: Buffer.from(credential).toString("base64url"),
        origin,
      }).pipe(
        Effect.provideService(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(171)),
        ),
      );
      const own = yield* client.listSessions(
        { afterCursor: "0", limit: 10 },
        { messageId: "request_own" },
      );
      expect(
        own.items.map(({ id, snoozedUntil, unread }) => ({
          id,
          snoozedUntil,
          unread,
        })),
      ).toEqual([
        { id: "session_alpha", snoozedUntil: undefined, unread: undefined },
        {
          id: "session_alpha_second",
          snoozedUntil: undefined,
          unread: undefined,
        },
      ]);
    }).pipe(Effect.scoped),
);

/** Links `target` to the fixture's Project: preview, then confirmation of that preview. */
const linkTarget = (
  fixture: Fixture,
  commandId: string,
  target:
    | {
        readonly host: string;
        readonly kind: "repo";
        readonly repository: string;
      }
    | { readonly kind: "folder"; readonly path: string },
) =>
  Effect.gen(function* () {
    const { containerId } = Schema.decodeUnknownSync(
      Schema.Struct({ containerId: Schema.String }),
    )(
      fixture.raw
        .prepare(
          "SELECT container_id AS containerId FROM projects WHERE project_id = ?",
        )
        .get(fixture.projectId),
    );
    const scope = { containerId, projectId: fixture.projectId };
    const change = { kind: "link" as const, target };
    const minted = yield* fixture.operator({
      method: "project.links.change.preview",
      parameters: { ...scope, change, commandId },
    });
    if (minted.method !== "project.links.change.preview")
      return yield* Effect.die("Expected a Project link preview.");
    yield* fixture.operator({
      method: "project.links.change.confirm",
      parameters: {
        ...scope,
        change,
        commandId,
        inputDigest: minted.inputDigest,
        proof: minted.proof,
      },
    });
    return scope;
  });

describe("Project links on the Node's own machine", () => {
  it.effect("links a readable folder and a repository, and lists both", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const folder = mkdtempSync(join(tmpdir(), "maia-link-"));
      const scope = yield* linkTarget(fixture, "command_folder", {
        kind: "folder",
        path: folder,
      });
      yield* linkTarget(fixture, "command_repo", {
        host: "github.com",
        kind: "repo",
        repository: "example-org/app",
      });
      const listed = yield* fixture.operator({
        method: "project.links.list",
        parameters: scope,
      });
      expect(
        listed.method === "project.links.list"
          ? listed.items
              .map(({ target }) => target)
              .toSorted((left, right) => left.kind.localeCompare(right.kind))
          : [],
      ).toEqual([
        { kind: "folder", path: folder },
        { host: "github.com", kind: "repo", repository: "example-org/app" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a folder that is missing or is a file, before any preview",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        const root = mkdtempSync(join(tmpdir(), "maia-link-"));
        const file = join(root, "notes.txt");
        writeFileSync(file, "x");
        const codes = yield* Effect.forEach(
          [join(root, "missing"), file],
          (path, index) =>
            errorOf(
              linkTarget(fixture, `command_bad_${String(index)}`, {
                kind: "folder",
                path,
              }),
            ),
        );
        expect(codes).toEqual(["path_invalid", "path_invalid"]);
        expect(
          fixture.raw
            .prepare("SELECT COUNT(*) AS n FROM project_link_previews")
            .get(),
        ).toEqual({ n: 0 });
      }).pipe(Effect.scoped),
  );

  it.effect("refuses a Session's credential: a person links", () =>
    Effect.gen(function* () {
      const fixture = yield* sessionPrincipalFixture;
      const agent = yield* launchedWorker(fixture, "command_agent");
      const scope = {
        containerId: "container_x",
        projectId: fixture.projectId,
      };
      const codes = yield* Effect.forEach(
        [
          { method: "project.links.list", parameters: scope },
          {
            method: "project.links.change.preview",
            parameters: {
              ...scope,
              change: {
                kind: "link",
                target: { kind: "folder", path: "/srv" },
              },
              commandId: "command_agent_link",
            },
          },
        ] as const,
        (request) => errorOf(fixture.asSession(agent.credential, request)),
      );
      expect(codes).toEqual(["role_denied", "role_denied"]);
    }).pipe(Effect.scoped),
  );
});

/** Points the fixture Project's repositories at a real folder holding `rules` as its tool rules file. */
const rulesRoot = (node: Effect.Success<typeof sessionPrincipalFixture>) => {
  const root = mkdtempSync(join(tmpdir(), "maia-woken-rules-"));
  node.raw
    .prepare("UPDATE repositories SET root_path = ? WHERE project_id = ?")
    .run(root, node.projectId);
  return (rules: unknown) => {
    mkdirSync(join(root, ".maia"), { recursive: true });
    writeFileSync(
      join(root, ".maia", "tool-rules.json"),
      JSON.stringify({ rules, schemaVersion: 1 }),
    );
  };
};

describe("a Session a send wakes while its Project's tool rules file is invalid", () => {
  it.live(
    "is not refused, asks a person for every request, and a valid deny rule still declines through the approval hold",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const writeRules = rulesRoot(node);
        const connectionId = yield* node.connection(4);
        const created = yield* node.operator({
          method: "session.create",
          parameters: {
            commandId: "command_create",
            connectionId,
            expectedRevision: "0",
            workspaceId: node.workspaceId,
          },
        });
        if (created.method !== "session.create")
          return yield* Effect.die("Expected a created Session.");
        const sessionId = created.session.id;
        const at = () =>
          Effect.map(
            node.database.showSession(sessionId),
            ({ session }) => session,
          );
        yield* node.operator({
          method: "session.start",
          parameters: {
            commandId: "command_start",
            expectedRevision: (yield* at()).revision,
            sessionId,
          },
        });
        yield* node.operator({
          method: "session.stop",
          parameters: {
            commandId: "command_stop",
            expectedRevision: (yield* at()).revision,
            sessionId,
          },
        });

        writeRules([{ action: "allow", kind: "command" }]);
        const refused = yield* node
          .operator({
            method: "session.resume",
            parameters: {
              commandId: "command_resume",
              expectedRevision: (yield* at()).revision,
              sessionId,
            },
          })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({ code: "configuration_invalid" });

        const turns = yield* node.turnsOn(node.database);
        const sent = yield* sendTurnRequest(turns, {
          method: "turn.send",
          parameters: {
            commandId: "command_send",
            expectedRevision: (yield* at()).revision,
            input: { text: "Run the tests.", type: "text" },
            sessionId,
          },
        });
        expect(sent).toMatchObject({ delivery: "new" });
        const woken = yield* at();
        expect(woken.state).not.toBe("stopped");
        const { activeTurn, queue } =
          yield* node.database.readTurnQueue(sessionId);
        const turnId = activeTurn?.id ?? queue[0]?.id ?? "";
        const ask = {
          executor: "codex-cli",
          forSessionOffered: false,
          kind: "command",
          sessionId,
          subject: { command: "touch outside", kind: "command" },
          summary: "touch outside",
          turnId,
          workspaceId: node.workspaceId,
        } as const;

        const asking = yield* Effect.forkChild(
          node.database.approvals.ask(ask),
        );
        const pending = yield* node.database.approvals.list({ limit: 10 }).pipe(
          Effect.flatMap(({ items }) =>
            items.length === 1 ? Effect.succeed(items) : Effect.fail("none"),
          ),
          Effect.retry({ schedule: Schedule.spaced("10 millis"), times: 300 }),
        );
        expect(pending).toMatchObject([{ status: "pending" }]);
        expect(pending[0]?.resolution).toBeUndefined();
        yield* node.database.approvals.respond("actor_local_user", {
          approvalId: pending[0]?.approvalId ?? "",
          commandId: "command_person_denies",
          decision: "deny",
          requestDigest: pending[0]?.requestDigest ?? "",
        });
        expect(yield* Fiber.join(asking)).toMatchObject({ decision: "deny" });

        writeRules([{ action: "deny", kind: "command", prefix: "touch" }]);
        expect(yield* node.database.approvals.ask(ask)).toMatchObject({
          decision: "deny",
        });
        const { items } = yield* node.database.approvals.list({
          limit: 10,
          pendingOnly: false,
        });
        expect(
          items.map(({ resolution }) => resolution?.actorId).toSorted(),
        ).toEqual(["actor_local_user", "tool-rule:1"]);
      }).pipe(Effect.scoped),
  );
});
