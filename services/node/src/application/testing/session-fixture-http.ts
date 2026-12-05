import { randomBytes } from "node:crypto";

import { Crypto, Effect } from "effect";

import { NodeApiServer } from "../../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../../runtime/node-api/request/index.js";

import { sessionPrincipalFixture } from "./session-principal.js";

/** The operator's bearer on a served fixture. */
export const operatorToken = randomBytes(32).toString("base64url");

/** A crypto whose digests and random bytes repeat, so a Session client's request IDs are stable. */
export const fixedCrypto = Crypto.make({
  digest: (_algorithm, data) => Effect.succeed(data),
  randomBytes: (size) => new Uint8Array(size).fill(171),
});

/** A Session principal fixture behind the real Node API on loopback: the operator's bearer and each Session's own credential reach it. */
export const serveFixture = (
  fixtureOf: typeof sessionPrincipalFixture = sessionPrincipalFixture,
) =>
  Effect.gen(function* () {
    const fixture = yield* fixtureOf;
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
    });
    return { fixture, origin: resource.origin };
  }).pipe(Effect.provide(NodeApiServer.layer));

/** A served fixture: the fixture and the Node API's origin. */
export type Served = Effect.Success<ReturnType<typeof serveFixture>>;

/** The HTTP status the Node answers a raw operation request with. */
export const post = (
  origin: string,
  headers: readonly (readonly [string, string])[],
  payload: unknown,
): Effect.Effect<number> =>
  Effect.promise(() =>
    fetch(`${origin}/api/v1/operations`, {
      body: JSON.stringify({
        kind: "request",
        messageId: "request_raw",
        payload,
        protocolVersion: "maia.protocol/v1alpha1",
      }),
      headers: new Headers([
        ["content-type", "application/json"],
        ...headers.map(([name, value]): [string, string] => [name, value]),
      ]),
      method: "POST",
    }).then((response) => response.status),
  );

/** A running Session and its credential, as a worker would hold them. */
export const joined = (served: Served, name: string) =>
  Effect.gen(function* () {
    const created = yield* served.fixture.operator({
      method: "session.create",
      parameters: {
        commandId: `command_http_${name}`,
        expectedRevision: "0",
        workspaceId: served.fixture.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Expected Session.");
    served.fixture.run(created.session.id);
    const launch = yield* served.fixture.launch(created.session.id);
    yield* Effect.addFinalizer(() => launch.end);
    return {
      authorization: [
        "authorization",
        `Maia-Session ${launch.credential.toString("base64url")}`,
      ] as const,
      id: created.session.id,
    };
  });
