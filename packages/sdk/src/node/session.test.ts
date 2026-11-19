import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import { MaiaClientError } from "../index.js";

import { createNodeApiEffectClient } from "./http.js";
import { connectSessionNodeApiEffect } from "./session.js";
import { startHttpFixture } from "./testing/discovery-fixture.js";

/** A deterministic Crypto service: every random byte is 171. */
const fixedCrypto = Crypto.make({
  digest: (_algorithm, data) => Effect.succeed(data),
  randomBytes: (size) => new Uint8Array(size).fill(171),
});

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Crypto.Crypto>,
) =>
  Effect.runPromise(
    Effect.provideService(Effect.flip(effect), Crypto.Crypto, fixedCrypto),
  );

void test("a Session connects with its own credential and no profile, descriptor or bearer", async () => {
  const http = await startHttpFixture("respond");
  const credential = randomBytes(32).toString("base64url");
  try {
    const connection = await Effect.runPromise(
      Effect.provideService(
        connectSessionNodeApiEffect({ credential, origin: http.origin }),
        Crypto.Crypto,
        fixedCrypto,
      ),
    );
    assert.equal(connection.status.method, "node.status");
    assert.deepEqual(http.requests, [
      { authorization: `Maia-Session ${credential}` },
    ]);
  } finally {
    await http.close();
  }
});

void test("a Session refuses an origin other than the exact loopback Node origin, a reach origin included", async () => {
  const credential = randomBytes(32).toString("base64url");
  const errors = await Promise.all(
    [
      "http://localhost:4100",
      "https://127.0.0.1:4100",
      "http://127.0.0.1:4100/api",
      // A reach origin (D-230) carries the operator's bearer alone.
      "http://127.0.0.2:4100",
      "http://10.0.0.5:8443",
      "",
    ].map((origin) => run(connectSessionNodeApiEffect({ credential, origin }))),
  );
  errors.forEach((error) => {
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
  });
});

void test("a malformed Session credential never leaves the process", async () => {
  const http = await startHttpFixture("respond");
  try {
    const error = await run(
      connectSessionNodeApiEffect({
        credential: "not a credential",
        origin: http.origin,
      }),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.deepEqual(http.requests, []);
  } finally {
    await http.close();
  }
});

void test("a Session credential never travels with an Invocation attachment", async () => {
  const http = await startHttpFixture("respond");
  try {
    const client = createNodeApiEffectClient({
      authorizationScheme: "session",
      credential: randomBytes(32).toString("base64url"),
      endpoint: {
        observationPath: "/api/v1/observations",
        operationPath: "/api/v1/operations",
        origin: http.origin,
        transport: "http-websocket",
      },
      invocationAuthentication: {
        credential: randomBytes(32).toString("base64url"),
        scheme: "maia.invocation-attachment/v1",
      },
    });
    const error = await Effect.runPromise(
      Effect.flip(client.status({ messageId: "request_session_attached" })),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.deepEqual(http.requests, []);
  } finally {
    await http.close();
  }
});

const fixtureEndpoint = (origin: string) =>
  ({
    observationPath: "/api/v1/observations",
    operationPath: "/api/v1/operations",
    origin,
    transport: "http-websocket",
  }) as const;

void test("a coordinator marks its operator requests and never carries another authority", async () => {
  const http = await startHttpFixture("respond");
  try {
    const coordinator = createNodeApiEffectClient({
      credential: "a".repeat(43),
      endpoint: fixtureEndpoint(http.origin),
      principal: "coordinator",
    });
    await Effect.runPromise(
      coordinator.status({ messageId: "request_coordinator" }),
    );
    assert.deepEqual(http.requests, [
      { authorization: `Bearer ${"a".repeat(43)}`, principal: "coordinator" },
    ]);
    const session = createNodeApiEffectClient({
      authorizationScheme: "session",
      credential: randomBytes(32).toString("base64url"),
      endpoint: fixtureEndpoint(http.origin),
      principal: "coordinator",
    });
    const error = await Effect.runPromise(
      Effect.flip(session.status({ messageId: "request_session_marked" })),
    );
    assert.ok(error instanceof MaiaClientError);
    assert.equal(error.code, "transport_failure");
    assert.equal(http.requests.length, 1);
  } finally {
    await http.close();
  }
});

void test("the transport sends a Session credential, a coordinator mark or an attachment to loopback alone, never to a reach origin", async () => {
  const reach = await startHttpFixture("respond", "127.0.0.2");
  const endpoint = {
    observationPath: "/api/v1/observations",
    operationPath: "/api/v1/operations",
    origin: reach.origin,
    transport: "http-websocket",
  } as const;
  const credential = randomBytes(32).toString("base64url");
  try {
    const clients = [
      createNodeApiEffectClient({
        authorizationScheme: "session",
        credential,
        endpoint,
      }),
      createNodeApiEffectClient({
        credential,
        endpoint,
        principal: "coordinator",
      }),
      createNodeApiEffectClient({
        credential,
        endpoint,
        invocationAuthentication: {
          credential: randomBytes(32).toString("base64url"),
          scheme: "maia.invocation-attachment/v1",
        },
      }),
    ];
    const errors = await Promise.all(
      clients.map((client) =>
        Effect.runPromise(
          Effect.flip(client.status({ messageId: "request_reach_refused" })),
        ),
      ),
    );
    errors.forEach((error) => {
      assert.ok(error instanceof MaiaClientError);
      assert.equal(error.code, "transport_failure");
    });
    assert.deepEqual(reach.requests, []);
    const bearer = createNodeApiEffectClient({ credential, endpoint });
    await Effect.runPromise(
      Effect.exit(bearer.status({ messageId: "request_reach_bearer" })),
    );
    assert.equal(reach.requests.length, 1);
  } finally {
    await reach.close();
  }
});
