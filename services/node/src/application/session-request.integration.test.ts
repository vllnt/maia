import { randomBytes } from "node:crypto";

import { it } from "@effect/vitest";
import { MaiaClientError } from "@maiaos/sdk";
import { connectSessionNodeApiEffect } from "@maiaos/sdk/node/effect";
import { Crypto, Effect } from "effect";
import { expect } from "vitest";

import { NodeApiServer } from "../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-api/request/index.js";

import { sessionPrincipalFixture } from "./testing/session-principal.js";

const operatorToken = randomBytes(32).toString("base64url");

const fixedCrypto = Crypto.make({
  digest: (_algorithm, data) => Effect.succeed(data),
  randomBytes: (size) => new Uint8Array(size).fill(171),
});

const serve = Effect.gen(function* () {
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
  });
  return { fixture, origin: resource.origin };
}).pipe(Effect.provide(NodeApiServer.layer));

const contextShow = { method: "context.show", parameters: {} } as const;

/** The HTTP status the Node answers a raw operation request with. */
const post = (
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

it.effect(
  "a worker reaches the Node over loopback HTTP with its own credential and no operator bearer",
  () =>
    Effect.gen(function* () {
      const { fixture, origin } = yield* serve;
      const sessionId = yield* fixture
        .operator({
          method: "session.create",
          parameters: {
            commandId: "command_http_worker",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        })
        .pipe(
          Effect.map((result) =>
            "session" in result
              ? (result.session as { readonly id: string }).id
              : "",
          ),
        );
      fixture.run(sessionId);
      const credential = (yield* fixture.launch(sessionId)).credential.toString(
        "base64url",
      );
      const connection = yield* connectSessionNodeApiEffect({
        credential,
        origin,
      }).pipe(Effect.provideService(Crypto.Crypto, fixedCrypto));
      expect(
        yield* connection.client.showCurrentContext(
          {},
          { messageId: "request_context" },
        ),
      ).toMatchObject({
        principal: { id: sessionId, kind: "session" },
        role: "worker",
      });
      const denied = yield* Effect.flip(
        connection.client.createSession(
          {
            commandId: "command_http_child",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
          { messageId: "request_child" },
        ),
      );
      expect(denied).toBeInstanceOf(MaiaClientError);
      expect(denied.remoteError).toMatchObject({ code: "role_denied" });
      expect(
        yield* post(origin, [["authorization", `Maia-Session ${credential}`]], {
          method: "project.list",
          parameters: { afterCursor: "0", limit: 10 },
        }),
      ).toBe(403);
    }).pipe(Effect.scoped),
);

it.effect(
  "refuses a Session credential sent as a bearer, beside an attachment or non-canonical",
  () =>
    Effect.gen(function* () {
      const { fixture, origin } = yield* serve;
      const sessionId = yield* fixture
        .operator({
          method: "session.create",
          parameters: {
            commandId: "command_http_worker",
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        })
        .pipe(
          Effect.map((result) =>
            "session" in result
              ? (result.session as { readonly id: string }).id
              : "",
          ),
        );
      fixture.run(sessionId);
      const credential = (yield* fixture.launch(sessionId)).credential.toString(
        "base64url",
      );
      const refused: readonly (readonly (readonly [string, string])[])[] = [
        [["authorization", `Bearer ${credential}`]],
        [
          ["authorization", `Maia-Session ${credential}`],
          ["x-maia-invocation-credential", credential],
        ],
        [["authorization", `Maia-Session ${credential}=`]],
        [["authorization", `Maia-Session ${credential.slice(1)}`]],
        [
          [
            "authorization",
            `Maia-Session ${randomBytes(32).toString("base64url")}`,
          ],
        ],
      ];
      const attempts = yield* Effect.forEach(refused, (headers) =>
        post(origin, headers, contextShow),
      );
      expect(attempts).toEqual([401, 401, 401, 401, 401]);
      expect(
        yield* post(
          origin,
          [["authorization", `Maia-Session ${credential}`]],
          contextShow,
        ),
      ).toBe(200);
    }).pipe(Effect.scoped),
);
