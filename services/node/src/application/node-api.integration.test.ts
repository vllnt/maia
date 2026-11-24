import { randomBytes } from "node:crypto";

import { it } from "@effect/vitest";
import {
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAIA_SUPPORTED_PROTOCOL_VERSIONS,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
} from "@maiaos/protocol";
import { classifyClientError, MaiaClientError } from "@maiaos/sdk";
import { createNodeApiClient } from "@maiaos/sdk/node";
import { Effect } from "effect";
import { expect } from "vitest";

import { NodeApiServer } from "../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-api/request/index.js";

import { sessionPrincipalFixture } from "./testing/session-principal.js";

const operatorToken = randomBytes(32).toString("base64url");

/** A Node on the protocol versions `supportedProtocolVersions` lists, or on the real window when it names none. */
const serveWindow = (supportedProtocolVersions?: readonly string[]) =>
  Effect.gen(function* () {
    const fixture = yield* sessionPrincipalFixture;
    const server = yield* NodeApiServer;
    const resource = yield* server.acquire({
      cursorSigningKey: randomBytes(32),
      database: fixture.database,
      executeRequest: makeLocalNodeRequestExecutor({
        executeControlRequest: (request) => fixture.operator(request),
        localCredential: operatorToken,
        status: () => Effect.die("The operator path is not under test."),
      }),
      executeSessionRequest: fixture.sessionExecutor,
      instanceId: "instance_s18_http",
      localCredential: operatorToken,
      requestForce: Effect.void,
      requestStop: Effect.void,
      ...(supportedProtocolVersions === undefined
        ? {}
        : { supportedProtocolVersions }),
    });
    return { fixture, origin: resource.origin };
  }).pipe(Effect.provide(NodeApiServer.layer));

const serve = serveWindow();

type Served = Effect.Success<typeof serve>;

// Version negotiation: the Node serves a client on a supported protocol
// version, gives any other client the update prompt before a handler runs, and
// writes nothing on that refusal.

const operatorBearer = [["authorization", `Bearer ${operatorToken}`]] as const;

/** Every table a mutation writes: its receipt, its journal events and its revision row. */
const rows = ({ fixture }: Served) => {
  const count = (table: string) =>
    Number(
      fixture.raw.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()
        ?.count,
    );
  return {
    aggregateRevisions: count("aggregate_revisions"),
    domainEvents: count("domain_events"),
    receipts: count("command_receipts"),
    sessions: count("sessions"),
  };
};

const createSession = (served: Served, commandId: string) => ({
  method: "session.create",
  parameters: {
    commandId,
    expectedRevision: "0",
    workspaceId: served.fixture.workspaceId,
  },
});

/** A raw request whose client claims `protocolVersion`, whatever that holds. */
const postClaiming = (
  served: Served,
  headers: readonly (readonly [string, string])[],
  request: { readonly payload: unknown; readonly protocolVersion?: unknown },
) =>
  Effect.promise(async () => {
    const response = await fetch(`${served.origin}/api/v1/operations`, {
      body: JSON.stringify({
        kind: "request",
        messageId: "request_zu1e",
        ...request,
      }),
      headers: new Headers([
        ["content-type", "application/json"],
        ...headers.map(([name, value]): [string, string] => [name, value]),
      ]),
      method: "POST",
    });
    return { body: await response.json(), status: response.status };
  });

it.effect("every supported protocol version reads and writes", () =>
  Effect.gen(function* () {
    const served = yield* serve;
    expect(MAIA_SUPPORTED_PROTOCOL_VERSIONS).toContain(MAIA_PROTOCOL_VERSION);
    yield* Effect.forEach(MAIA_SUPPORTED_PROTOCOL_VERSIONS, (version, index) =>
      Effect.gen(function* () {
        const before = rows(served);
        const { body, status } = yield* postClaiming(served, operatorBearer, {
          payload: createSession(served, `command_zu1e_${String(index)}`),
          protocolVersion: version,
        });
        expect(status).toBe(200);
        expect(localNodeResponseEnvelopeSchema.parse(body).payload.ok).toBe(
          true,
        );
        expect(rows(served).sessions).toBe(before.sessions + 1);
        expect(rows(served).receipts).toBe(before.receipts + 1);
      }),
    );
  }).pipe(Effect.scoped),
);

it.effect(
  "a client on an unsupported version gets the update prompt and nothing is written",
  () =>
    Effect.gen(function* () {
      const served = yield* serve;
      const before = rows(served);
      yield* Effect.forEach(
        ["maia.protocol/v1", "maia.protocol/v2"],
        (claimed) =>
          Effect.gen(function* () {
            const { body, status } = yield* postClaiming(
              served,
              operatorBearer,
              {
                payload: createSession(served, "command_zu1e_refused"),
                protocolVersion: claimed,
              },
            );
            expect(status).toBe(426);
            // The refusal answers the client's own request in the version it spoke.
            expect(body).toMatchObject({
              correlationId: "request_zu1e",
              kind: "response",
              payload: {
                error: {
                  code: PROTOCOL_INCOMPATIBLE_ERROR_CODE,
                  retryable: false,
                },
                ok: false,
              },
              protocolVersion: claimed,
            });
            const { message } = (
              body as { payload: { error: { message: string } } }
            ).payload.error;
            expect(message).toContain(claimed);
            MAIA_SUPPORTED_PROTOCOL_VERSIONS.forEach((version) => {
              expect(message).toContain(version);
            });
            expect(message).toMatch(/update/iu);
          }),
      );
      expect(rows(served)).toEqual(before);
      // The refusal claims no command ID: the same command runs on a supported version.
      const retried = yield* postClaiming(served, operatorBearer, {
        payload: createSession(served, "command_zu1e_refused"),
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
      expect(retried.status).toBe(200);
      expect(rows(served).sessions).toBe(before.sessions + 1);
    }).pipe(Effect.scoped),
);

it.effect(
  "a request that claims no well-formed version stays an invalid frame",
  () =>
    Effect.gen(function* () {
      const served = yield* serve;
      const before = rows(served);
      yield* Effect.forEach(
        [
          undefined,
          7,
          JSON.parse("null") as unknown,
          "other.protocol/v1",
          "maia.protocol/v2\nforged",
        ],
        (protocolVersion) =>
          Effect.gen(function* () {
            const { body, status } = yield* postClaiming(
              served,
              operatorBearer,
              {
                payload: createSession(served, "command_zu1e_malformed"),
                protocolVersion,
              },
            );
            expect(status).toBe(400);
            expect(body).toMatchObject({
              payload: { error: { code: "frame_invalid" }, ok: false },
            });
          }),
      );
      expect(rows(served)).toEqual(before);
    }).pipe(Effect.scoped),
);

it.effect(
  "a caller without the operator bearer learns nothing about the window",
  () =>
    Effect.gen(function* () {
      const served = yield* serve;
      const before = rows(served);
      const { body, status } = yield* postClaiming(served, [], {
        payload: createSession(served, "command_zu1e_anonymous"),
        protocolVersion: "maia.protocol/v2",
      });
      expect(status).toBe(401);
      expect(body).toMatchObject({
        payload: { error: { code: "authentication_failed" }, ok: false },
      });
      expect(rows(served)).toEqual(before);
    }).pipe(Effect.scoped),
);

/** A version before and a version after the Node's current one, for a window of two. */
const OLDER_PROTOCOL_VERSION = "maia.protocol/v1alpha0";
const NEWER_PROTOCOL_VERSION = "maia.protocol/v1alpha2";

it.effect(
  "a window of two versions serves a client on either and answers it in the version it spoke",
  () =>
    Effect.gen(function* () {
      const window = [OLDER_PROTOCOL_VERSION, MAIA_PROTOCOL_VERSION];
      const served = yield* serveWindow(window);
      yield* Effect.forEach(window, (version, index) =>
        Effect.gen(function* () {
          const before = rows(served);
          const written = yield* postClaiming(served, operatorBearer, {
            payload: createSession(
              served,
              `command_zu1e_window_${String(index)}`,
            ),
            protocolVersion: version,
          });
          expect(written.status).toBe(200);
          expect(written.body).toMatchObject({
            correlationId: "request_zu1e",
            payload: { ok: true },
            protocolVersion: version,
          });
          expect(rows(served).sessions).toBe(before.sessions + 1);
          // A refusal by the handler carries the client's version too.
          const missing = yield* postClaiming(served, operatorBearer, {
            payload: {
              method: "session.create",
              parameters: {
                commandId: `command_zu1e_missing_${String(index)}`,
                expectedRevision: "0",
                workspaceId: "workspace_missing",
              },
            },
            protocolVersion: version,
          });
          expect(missing.status).toBeGreaterThanOrEqual(400);
          expect(missing.body).toMatchObject({
            correlationId: "request_zu1e",
            payload: { ok: false },
            protocolVersion: version,
          });
        }),
      );
      // A version outside the window is still refused, and the prompt names both served versions.
      const before = rows(served);
      const refused = yield* postClaiming(served, operatorBearer, {
        payload: createSession(served, "command_zu1e_window_third"),
        protocolVersion: NEWER_PROTOCOL_VERSION,
      });
      expect(refused.status).toBe(426);
      const { message } = (
        refused.body as { payload: { error: { message: string } } }
      ).payload.error;
      window.forEach((version) => {
        expect(message).toContain(version);
      });
      expect(message).toContain(NEWER_PROTOCOL_VERSION);
      expect(rows(served)).toEqual(before);
    }).pipe(Effect.scoped),
);

it.effect(
  "a Node whose window dropped a client's version refuses it before any write",
  () =>
    Effect.gen(function* () {
      const served = yield* serveWindow([NEWER_PROTOCOL_VERSION]);
      const before = rows(served);
      const refused = yield* postClaiming(served, operatorBearer, {
        payload: createSession(served, "command_zu1e_dropped"),
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
      expect(refused.status).toBe(426);
      expect(refused.body).toMatchObject({
        correlationId: "request_zu1e",
        payload: {
          error: { code: PROTOCOL_INCOMPATIBLE_ERROR_CODE, retryable: false },
          ok: false,
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
      const { message } = (
        refused.body as { payload: { error: { message: string } } }
      ).payload.error;
      expect(message).toContain(MAIA_PROTOCOL_VERSION);
      expect(message).toContain(NEWER_PROTOCOL_VERSION);
      expect(rows(served)).toEqual(before);
      const accepted = yield* postClaiming(served, operatorBearer, {
        payload: createSession(served, "command_zu1e_dropped"),
        protocolVersion: NEWER_PROTOCOL_VERSION,
      });
      expect(accepted.status).toBe(200);
      expect(rows(served).sessions).toBe(before.sessions + 1);
    }).pipe(Effect.scoped),
);

it.effect(
  "the SDK gets the update prompt for a refused mutation, never an unknown outcome",
  () =>
    Effect.gen(function* () {
      const served = yield* serveWindow([NEWER_PROTOCOL_VERSION]);
      const before = rows(served);
      const client = createNodeApiClient({
        credential: operatorToken,
        endpoint: {
          observationPath: NODE_API_OBSERVATION_PATH,
          operationPath: NODE_API_OPERATION_PATH,
          origin: served.origin,
          transport: "http-websocket",
        },
      });
      const failure = yield* Effect.flip(
        Effect.tryPromise({
          catch: (error) => error,
          try: () =>
            client.createSession(
              {
                commandId: "command_zu1e_sdk",
                expectedRevision: "0",
                workspaceId: served.fixture.workspaceId,
              },
              { messageId: "request_zu1e_sdk" },
            ),
        }),
      );
      expect(failure).toBeInstanceOf(MaiaClientError);
      const classified = classifyClientError(failure, { mutation: true });
      expect(classified).toMatchObject({
        code: PROTOCOL_INCOMPATIBLE_ERROR_CODE,
        kind: "refused",
        retryable: false,
      });
      expect(classified.message).toContain(MAIA_PROTOCOL_VERSION);
      expect(classified.message).toMatch(/update/iu);
      expect(rows(served)).toEqual(before);
    }).pipe(Effect.scoped),
);
