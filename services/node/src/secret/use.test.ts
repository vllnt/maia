import { createServer } from "node:http";
import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { SecretHttpParameters } from "@maiaos/protocol";
import { Deferred, Effect, Exit, Fiber, Semaphore } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { makeMemorySecretStore } from "../testing/memory-secret-store.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../testing/port-lease-database.js";

import { executeSecretRequest } from "./application.js";
import { makeSecretRecords, type SecretRecords } from "./records.js";
import {
  makeSecretUse,
  maskSecret,
  MAX_LIVE_SECRET_REFERENCES_PER_SESSION,
  MAX_SECRET_HTTP_RESPONSE_BYTES,
  secretHttpClientLayer,
} from "./use.js";

const FAKE_VALUE = "not-a-real-secret-0000";
const NAME = "deploy_key";
const ORIGIN = "https://api.example.com";
const ASKER = { actorId: "actor_session_01", sessionId: "session_01" };
const OTHER = { actorId: "actor_session_02", sessionId: "session_02" };

type Answer = (
  request: HttpClientRequest.HttpClientRequest,
) => "network-error" | "no-answer" | Response;

/** Answers with the headers that may carry the value, as a careless API would. */
const echo: Answer = ({ headers }) =>
  new Response(
    `seen ${headers.authorization ?? ""} ${headers["x-api-key"] ?? ""}`,
    {
      headers: { "content-type": "text/plain" },
    },
  );

/** A client that answers as `answer` says and keeps every request it saw. */
const fakeClient = (answer: Answer) => {
  const seen: HttpClientRequest.HttpClientRequest[] = [];
  const client = HttpClient.make((request) => {
    seen.push(request);
    const response = answer(request);
    if (response === "no-answer") return Effect.never;
    return response === "network-error"
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });
  return { client, seen };
};

type Binding = {
  readonly header?: string;
  readonly origin?: string;
  readonly projectId?: string;
  readonly workspaceId?: string;
};

/** A person sets `name` to the fake value, bound as `binding` says. */
const setSecret = (
  services: Parameters<typeof executeSecretRequest>[0],
  name: string,
  binding: Binding,
) =>
  Effect.gen(function* () {
    const preview = yield* executeSecretRequest(services, {
      method: "secret.set.preview",
      parameters: { ...binding, name },
    });
    if (preview.method !== "secret.set.preview")
      return yield* Effect.die("Expected a preview.");
    yield* executeSecretRequest(services, {
      method: "secret.set.confirm",
      parameters: {
        ...binding,
        commandId: `command_set_${name}`,
        expectedRevision: preview.expectedRevision,
        expiresAt: preview.expiresAt,
        inputDigest: preview.inputDigest,
        name,
        secretValue: FAKE_VALUE,
      },
    });
  });

/** The Workspace and Project `insertSession` puts every Session in. */
const SCOPE = { projectId: "project_ports", workspaceId: "workspace_ports" };
const BOUND: Binding = { origin: ORIGIN, ...SCOPE };

const setup = (
  answer: Answer = echo,
  binding = BOUND,
  client?: HttpClient.HttpClient,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-12-05T10:00:00.000Z"));
    const database = openPortLeaseDatabase();
    insertSession(database, ASKER.sessionId);
    insertSession(database, OTHER.sessionId);
    const records = makeSecretRecords({
      database,
      semaphore: yield* Semaphore.make(1),
    });
    const store = makeMemorySecretStore();
    const services = {
      client: showAuthenticatedClientContext("fixture"),
      records,
      store,
    };
    yield* setSecret(services, NAME, binding);
    const fake = fakeClient(answer);
    const use = yield* makeSecretUse({
      client: client ?? fake.client,
      records,
      store,
    });
    const { seen } = fake;
    return { database, seen, services, use };
  });

type Fixture = Effect.Success<ReturnType<typeof setup>>;

const referenceOf = (fixture: Fixture, sessionId = ASKER.sessionId) =>
  Effect.map(
    fixture.use.reference(sessionId, { name: NAME }),
    ({ reference }) => reference,
  );

const request = (
  reference: string,
  change: Partial<SecretHttpParameters> = {},
): SecretHttpParameters => ({
  commandId: "command_use_01",
  method: "GET",
  reference,
  url: `${ORIGIN}/v1/me`,
  ...change,
});

const failure = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), ({ code, message }) => ({ code, message }));

/** Every row of every table, as one text a scan reads. */
const everythingStored = (database: DatabaseSync): string =>
  database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all()
    .map((table) =>
      JSON.stringify(
        database.prepare(`SELECT * FROM "${String(table.name)}"`).all(),
        (_key, value: unknown) =>
          typeof value === "bigint" ? value.toString() : value,
      ),
    )
    .join("\n");

/** The `secret.used` payload of the asker's GET to the bound origin. */
const used = (outcome: string, status?: number) => ({
  method: "GET",
  name: NAME,
  origin: ORIGIN,
  outcome,
  sessionId: ASKER.sessionId,
  ...(status === undefined ? {} : { status }),
});

const usedEvents = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'secret.used'",
    )
    .all()
    .map(({ payload }) => JSON.parse(String(payload)) as unknown);

describe("a reference", () => {
  it.effect("names the secret's origin and header and holds no value", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const result = yield* fixture.use.reference(ASKER.sessionId, {
        name: NAME,
      });
      expect(result).toMatchObject({
        expiresAt: "2026-12-05T10:10:00.000Z",
        header: "authorization",
        method: "secret.reference",
        name: NAME,
        origin: ORIGIN,
      });
      expect(result.reference).toMatch(/^secretref_[a-f0-9]{64}$/u);
      expect(JSON.stringify(result)).not.toContain(FAKE_VALUE);
    }),
  );

  it.effect("is refused for a name with no value", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      expect(
        yield* failure(
          fixture.use.reference(ASKER.sessionId, { name: "other_key" }),
        ),
      ).toMatchObject({ code: "secret_not_set" });
    }),
  );

  it.effect("is refused for a secret set for no Workspace and Project", () =>
    Effect.gen(function* () {
      const fixture = yield* setup(echo, { origin: ORIGIN });
      expect(yield* failure(referenceOf(fixture))).toMatchObject({
        code: "secret_session_refused",
      });
    }),
  );

  it.effect("is refused for a secret set without an origin", () =>
    Effect.gen(function* () {
      const fixture = yield* setup(echo, {});
      expect(yield* failure(referenceOf(fixture))).toMatchObject({
        code: "secret_unbound",
      });
    }),
  );

  it.effect("stops at the per-Session limit of live references", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.forEach(
        Array.from({ length: MAX_LIVE_SECRET_REFERENCES_PER_SESSION }),
        () => referenceOf(fixture),
      );
      expect(yield* failure(referenceOf(fixture))).toMatchObject({
        code: "secret_request_limit",
      });
      yield* referenceOf(fixture, OTHER.sessionId);
    }),
  );
});

describe("a request with a secret", () => {
  it.effect(
    "carries the value as a bearer token to the bound origin and returns it masked",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const result = yield* fixture.use.send(
          ASKER,
          request(yield* referenceOf(fixture)),
        );
        expect(fixture.seen).toHaveLength(1);
        expect(fixture.seen[0]?.url).toBe(`${ORIGIN}/v1/me`);
        expect(fixture.seen[0]?.headers.authorization).toBe(
          `Bearer ${FAKE_VALUE}`,
        );
        expect(result).toMatchObject({
          contentType: "text/plain",
          delivery: "new",
          method: "secret.http",
          name: NAME,
          origin: ORIGIN,
          status: 200,
          truncated: false,
        });
        expect(result.body).toContain("Bearer [secret]");
        expect(JSON.stringify(result)).not.toContain(FAKE_VALUE);
        expect(usedEvents(fixture.database)).toEqual([
          {
            method: "GET",
            name: NAME,
            origin: ORIGIN,
            outcome: "responded",
            sessionId: ASKER.sessionId,
            status: 200,
          },
        ]);
        expect(everythingStored(fixture.database)).not.toContain(FAKE_VALUE);
      }),
  );

  it.effect("puts the value as it is in the header a person named", () =>
    Effect.gen(function* () {
      const fixture = yield* setup(echo, { ...BOUND, header: "x-api-key" });
      yield* fixture.use.send(ASKER, request(yield* referenceOf(fixture)));
      expect(fixture.seen[0]?.headers["x-api-key"]).toBe(FAKE_VALUE);
      expect(fixture.seen[0]?.headers.authorization).toBeUndefined();
    }),
  );

  it.effect("refuses another origin and sends nothing", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const reference = yield* referenceOf(fixture);
      const refusals = yield* Effect.forEach(
        [
          "https://evil.example.net/v1/me",
          "http://api.example.com/v1/me",
          "https://api.example.com:8443/v1/me",
          "https://user@api.example.com/v1/me",
        ],
        (url, index) =>
          Effect.flatMap(referenceOf(fixture), (fresh) =>
            failure(
              fixture.use.send(
                ASKER,
                request(index === 0 ? reference : fresh, { url }),
              ),
            ),
          ),
      );
      expect(refusals.map(({ code }) => code)).toEqual(
        Array.from({ length: 4 }, () => "secret_origin_refused"),
      );
      expect(fixture.seen).toEqual([]);
    }),
  );

  it.effect(
    "refuses a redirect, records the use, and refuses a retry the same way without sending",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup(
          () =>
            new Response(undefined, {
              headers: { location: "https://evil.example.net/" },
              status: 302,
            }),
        );
        const parameters = request(yield* referenceOf(fixture));
        const refusals = [
          yield* failure(fixture.use.send(ASKER, parameters)),
          yield* failure(fixture.use.send(ASKER, parameters)),
        ];
        expect(refusals.map(({ code }) => code)).toEqual([
          "secret_origin_refused",
          "secret_origin_refused",
        ]);
        expect(fixture.seen).toHaveLength(1);
        expect(usedEvents(fixture.database)).toEqual([
          used("redirect_refused", 302),
        ]);
      }),
  );

  it.effect(
    "records a request that fails before a response, naming the origin and never the value",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup(() => "network-error");
        const refused = yield* failure(
          fixture.use.send(ASKER, request(yield* referenceOf(fixture))),
        );
        expect(refused).toEqual({
          code: "transport_failed",
          message: `The request to ${ORIGIN} failed before a full response; ask for a new reference to try again.`,
        });
        expect(usedEvents(fixture.database)).toEqual([
          used("transport_failed"),
        ]);
      }),
  );

  it.effect("records a request the origin never answers", () =>
    Effect.gen(function* () {
      const fixture = yield* setup(() => "no-answer");
      const sending = yield* Effect.forkChild(
        failure(fixture.use.send(ASKER, request(yield* referenceOf(fixture)))),
      );
      yield* TestClock.adjust("15 seconds");
      expect(yield* Fiber.join(sending)).toMatchObject({
        code: "deadline_exceeded",
      });
      expect(fixture.seen).toHaveLength(1);
      expect(usedEvents(fixture.database)).toEqual([used("timeout")]);
    }),
  );

  it.effect("records a request whose body read fails, with its status", () =>
    Effect.gen(function* () {
      const fixture = yield* setup(
        () =>
          new Response(
            new ReadableStream({
              start: (controller) => {
                controller.error(new Error("connection reset"));
              },
            }),
          ),
      );
      expect(
        yield* failure(
          fixture.use.send(ASKER, request(yield* referenceOf(fixture))),
        ),
      ).toMatchObject({ code: "transport_failed" });
      expect(usedEvents(fixture.database)).toEqual([
        used("transport_failed", 200),
      ]);
    }),
  );

  it.effect("masks the value in the response's content type", () =>
    Effect.gen(function* () {
      const fixture = yield* setup(
        () =>
          new Response("{}", {
            headers: { "content-type": `text/plain; token=${FAKE_VALUE}` },
          }),
      );
      const result = yield* fixture.use.send(
        ASKER,
        request(yield* referenceOf(fixture)),
      );
      expect(result.contentType).toBe("text/plain; token=[secret]");
    }),
  );

  it.effect("refuses a reference that ran out", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const reference = yield* referenceOf(fixture);
      yield* TestClock.adjust("10 minutes");
      expect(
        yield* failure(fixture.use.send(ASKER, request(reference))),
      ).toMatchObject({ code: "secret_reference_invalid" });
      expect(fixture.seen).toEqual([]);
    }),
  );

  it.effect("refuses a reference used once already", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const reference = yield* referenceOf(fixture);
      yield* fixture.use.send(ASKER, request(reference));
      expect(
        yield* failure(
          fixture.use.send(
            ASKER,
            request(reference, { commandId: "command_use_02" }),
          ),
        ),
      ).toMatchObject({ code: "secret_reference_invalid" });
      expect(fixture.seen).toHaveLength(1);
    }),
  );

  it.effect("refuses another Session's reference and spends it", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const reference = yield* referenceOf(fixture);
      expect(
        yield* failure(fixture.use.send(OTHER, request(reference))),
      ).toMatchObject({ code: "secret_reference_invalid" });
      expect(
        yield* failure(fixture.use.send(ASKER, request(reference))),
      ).toMatchObject({ code: "secret_reference_invalid" });
      expect(fixture.seen).toEqual([]);
    }),
  );

  it.effect("refuses the secret's own header and a body on a GET", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const ownHeader = yield* failure(
        fixture.use.send(
          ASKER,
          request(yield* referenceOf(fixture), {
            headers: { authorization: "Bearer guess" },
          }),
        ),
      );
      const getBody = yield* failure(
        fixture.use.send(
          ASKER,
          request(yield* referenceOf(fixture), { body: "{}" }),
        ),
      );
      expect([ownHeader.code, getBody.code]).toEqual([
        "configuration_invalid",
        "configuration_invalid",
      ]);
      expect(fixture.seen).toEqual([]);
    }),
  );

  it.effect("cuts a long body at the cap and says so", () =>
    Effect.gen(function* () {
      const fixture = yield* setup(
        () => new Response("a".repeat(MAX_SECRET_HTTP_RESPONSE_BYTES + 10)),
      );
      const result = yield* fixture.use.send(
        ASKER,
        request(yield* referenceOf(fixture)),
      );
      expect(result.truncated).toBe(true);
      expect(result.body).toHaveLength(MAX_SECRET_HTTP_RESPONSE_BYTES);
    }),
  );

  it.effect(
    "replays a retry with the same command ID from its receipt, without a body or a second request",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const parameters = request(yield* referenceOf(fixture));
        const first = yield* fixture.use.send(ASKER, parameters);
        const retry = yield* fixture.use.send(ASKER, parameters);
        expect(fixture.seen).toHaveLength(1);
        expect(retry).toMatchObject({
          delivery: "duplicate",
          receipt: first.receipt,
          status: 200,
        });
        expect(retry.body).toBeUndefined();
      }),
  );
});

/** Runs until the fake client has seen a request: the value has left the Node. */
const awaitSent = (fixture: Fixture): Effect.Effect<void> =>
  Effect.suspend(() =>
    fixture.seen.length > 0
      ? Effect.void
      : Effect.andThen(Effect.yieldNow, awaitSent(fixture)),
  );

/** Gives the other fibers `turns` turns, so an interruption reaches its fiber. */
const yieldTurns = (turns = 10): Effect.Effect<void> =>
  turns === 0
    ? Effect.void
    : Effect.andThen(Effect.yieldNow, yieldTurns(turns - 1));

/** The records, with `recordUse` held at its start until `gate` opens; `reached` says it got there. */
const heldRecords = (fixture: Fixture) =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<boolean>();
    const reached = yield* Deferred.make<boolean>();
    const { records } = fixture.services;
    const held: SecretRecords = {
      ...records,
      recordUse: (command, record) =>
        Deferred.succeed(reached, true).pipe(
          Effect.andThen(Deferred.await(gate)),
          Effect.andThen(records.recordUse(command, record)),
        ),
    };
    return { gate, held, reached };
  });

/** The intents the Node holds: requests out without a recorded end. */
const intents = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT command_id AS commandId, name, origin, method FROM secret_use_intents",
    )
    .all()
    .map((row) => ({ ...row }));

/** A body whose read starts and never ends; `reads` counts the reads it got. */
const endless = (reads: { count: number }) => () =>
  new Response(
    new ReadableStream({
      pull: () => {
        reads.count += 1;
        return Promise.withResolvers<undefined>().promise;
      },
    }),
    { status: 200 },
  );

/** Runs until the body read has started. */
const awaitRead = (reads: { readonly count: number }): Effect.Effect<void> =>
  Effect.suspend(() =>
    reads.count > 0
      ? Effect.void
      : Effect.andThen(Effect.yieldNow, awaitRead(reads)),
  );

/** What the start of the asker's use writes, with its command. */
const STARTED = {
  command: {
    actorId: ASKER.actorId,
    commandId: "command_taken",
    referenceDigest: "use_taken",
  },
  start: {
    method: "GET",
    name: NAME,
    origin: ORIGIN,
    sessionId: ASKER.sessionId,
  },
} as const;

describe("a use the Node stops (SECRET-USE-DURABLE)", () => {
  it.effect("records a use that ends normally once and leaves no intent", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* fixture.use.send(ASKER, request(yield* referenceOf(fixture)));
      expect(usedEvents(fixture.database)).toEqual([used("responded", 200)]);
      expect(intents(fixture.database)).toEqual([]);
    }),
  );

  it.effect(
    "records the use when an interruption lands after the response and before the record",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const { gate, held, reached } = yield* heldRecords(fixture);
        const use = yield* makeSecretUse({
          client: fakeClient(echo).client,
          records: held,
          store: fixture.services.store,
        });
        const reference = yield* use.reference(ASKER.sessionId, { name: NAME });
        const sending = yield* Effect.forkChild(
          use.send(ASKER, request(reference.reference)),
        );
        yield* Deferred.await(reached);
        const stopping = yield* Effect.forkChild(Fiber.interrupt(sending));
        yield* yieldTurns();
        expect(stopping.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(gate, true);
        yield* Fiber.join(stopping);
        expect(Exit.hasInterrupts(yield* Fiber.await(sending))).toBe(true);
        expect(usedEvents(fixture.database)).toEqual([used("responded", 200)]);
      }),
  );

  it.effect(
    "records an interrupted request as unknown, and a retry learns that without sending again",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup(() => "no-answer");
        const parameters = request(yield* referenceOf(fixture));
        const sending = yield* Effect.forkChild(
          fixture.use.send(ASKER, parameters),
        );
        yield* awaitSent(fixture);
        expect(intents(fixture.database)).toEqual([
          {
            commandId: "command_use_01",
            method: "GET",
            name: NAME,
            origin: ORIGIN,
          },
        ]);
        expect(everythingStored(fixture.database)).not.toContain(FAKE_VALUE);
        yield* Fiber.interrupt(sending);
        expect(usedEvents(fixture.database)).toEqual([used("unknown")]);
        expect(intents(fixture.database)).toEqual([]);
        expect(yield* failure(fixture.use.send(ASKER, parameters))).toEqual({
          code: "outcome_unknown",
          message: `The Node stopped before it learned how the request to ${ORIGIN} ended; ask for a new reference to try again.`,
        });
        expect(fixture.seen).toHaveLength(1);
      }),
  );

  it.effect(
    "records a request interrupted while its body is read as unknown",
    () =>
      Effect.gen(function* () {
        const reads = { count: 0 };
        const fixture = yield* setup(endless(reads));
        const sending = yield* Effect.forkChild(
          fixture.use.send(ASKER, request(yield* referenceOf(fixture))),
        );
        yield* awaitRead(reads);
        yield* Fiber.interrupt(sending);
        expect(usedEvents(fixture.database)).toEqual([used("unknown")]);
      }),
  );

  it.effect(
    "records a request the Node never settled as unknown when the Node starts again",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup(() => "no-answer");
        const parameters = request(yield* referenceOf(fixture));
        const stopped = yield* Effect.forkChild(
          fixture.use.send(ASKER, parameters),
        );
        yield* awaitSent(fixture);
        expect(usedEvents(fixture.database)).toEqual([]);
        const restarted = yield* makeSecretUse({
          client: fakeClient(echo).client,
          records: fixture.services.records,
          store: fixture.services.store,
        });
        expect(usedEvents(fixture.database)).toEqual([used("unknown")]);
        expect(yield* failure(restarted.send(ASKER, parameters))).toMatchObject(
          { code: "outcome_unknown" },
        );
        yield* Fiber.interrupt(stopped);
        expect(usedEvents(fixture.database)).toEqual([used("unknown")]);
        expect(intents(fixture.database)).toEqual([]);
        expect(fixture.seen).toHaveLength(1);
      }),
  );

  it.effect(
    "records a use under its reference when another operation takes its command ID mid-request, and the Node still starts",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup(() => "no-answer");
        const { records, store } = fixture.services;
        const stopped = yield* Effect.forkChild(
          fixture.use.send(ASKER, request(yield* referenceOf(fixture))),
        );
        yield* awaitSent(fixture);
        yield* records.request(ASKER, {
          commandId: "command_use_01",
          name: "other_key",
        });
        yield* makeSecretUse({
          client: fakeClient(echo).client,
          records,
          store,
        });
        yield* Fiber.interrupt(stopped);
        expect(usedEvents(fixture.database)).toEqual([used("unknown")]);
        expect(intents(fixture.database)).toEqual([]);
        expect(
          fixture.database
            .prepare(
              "SELECT command_id AS commandId FROM command_receipts WHERE method = 'secret.http'",
            )
            .all()
            .map(({ commandId }) => String(commandId)),
        ).toEqual([expect.stringMatching(/^secret\.used:[a-f0-9-]{36}$/u)]);
      }),
  );

  it.effect(
    "starts the use service when it cannot record what a stopped Node left",
    () =>
      Effect.gen(function* () {
        const { records, store } = (yield* setup()).services;
        const use = yield* makeSecretUse({
          client: fakeClient(echo).client,
          records: {
            ...records,
            settleUnfinishedUses: () =>
              Effect.fail(makeNodeRuntimeError("storage_failed", "disk full")),
          },
          store,
        });
        expect(
          yield* use.reference(ASKER.sessionId, { name: NAME }),
        ).toMatchObject({ name: NAME });
      }),
  );

  it.effect(
    "refuses to start a use whose command ID a receipt or another use holds",
    () =>
      Effect.gen(function* () {
        const { records } = (yield* setup()).services;
        yield* records.request(ASKER, {
          commandId: "command_taken",
          name: "other_key",
        });
        const second = { ...STARTED.command, commandId: "command_twice" };
        yield* records.startUse(second, STARTED.start);
        const refusals = [
          yield* failure(records.startUse(STARTED.command, STARTED.start)),
          yield* failure(records.startUse(second, STARTED.start)),
        ];
        expect(refusals.map(({ code }) => code)).toEqual([
          "storage_conflict",
          "storage_conflict",
        ]);
      }),
  );
});

/** A loopback server that counts the requests it gets and answers each with `answer`. */
const loopback = (answer: (url: string) => Response) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly close: () => void;
      readonly hits: string[];
      readonly url: string;
    }>((resume) => {
      const hits: string[] = [];
      const server = createServer((incoming, outgoing) => {
        hits.push(incoming.headers.authorization ?? "");
        const response = answer(incoming.url ?? "/");
        outgoing.writeHead(
          response.status,
          Object.fromEntries(response.headers),
        );
        outgoing.end();
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port =
          typeof address === "object" && address !== null ? address.port : 0;
        resume(
          Effect.succeed({
            close: () => {
              server.closeAllConnections();
              server.close();
            },
            hits,
            url: `http://127.0.0.1:${String(port)}`,
          }),
        );
      });
    }),
    ({ close }) => Effect.sync(close),
  );

describe("the Node's HTTP client", () => {
  it.effect(
    "hands a redirect to another origin back unfollowed, so the use is refused and recorded and the second origin gets nothing",
    () =>
      Effect.gen(function* () {
        const elsewhere = yield* loopback(() => new Response("took it"));
        const bound = yield* loopback(
          () =>
            new Response(undefined, {
              headers: { location: `${elsewhere.url}/stolen` },
              status: 302,
            }),
        );
        const platform = yield* HttpClient.HttpClient.pipe(
          Effect.provide(secretHttpClientLayer),
        );
        const toLoopback = HttpClient.mapRequest(platform, (sent) =>
          HttpClientRequest.setUrl(
            sent,
            `${bound.url}${new URL(sent.url).pathname}`,
          ),
        );
        const fixture = yield* setup(echo, BOUND, toLoopback);
        const refused = yield* failure(
          fixture.use.send(ASKER, request(yield* referenceOf(fixture))),
        );
        expect(refused.code).toBe("secret_origin_refused");
        expect(bound.hits).toEqual([`Bearer ${FAKE_VALUE}`]);
        expect(elsewhere.hits).toEqual([]);
        expect(usedEvents(fixture.database)).toEqual([
          used("redirect_refused", 302),
        ]);
      }).pipe(Effect.scoped),
  );
});

describe("maskSecret", () => {
  it("masks every copy and a cut copy at the end", () => {
    expect(maskSecret(`a ${FAKE_VALUE} b ${FAKE_VALUE}`, FAKE_VALUE)).toBe(
      "a [secret] b [secret]",
    );
    expect(maskSecret(`cut ${FAKE_VALUE.slice(0, 5)}`, FAKE_VALUE)).toBe(
      "cut [secret]",
    );
    expect(maskSecret("nothing here", FAKE_VALUE)).toBe("nothing here");
  });
});
