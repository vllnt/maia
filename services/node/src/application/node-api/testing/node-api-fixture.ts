import { randomBytes } from "node:crypto";

import { Effect } from "effect";

import { NodeApiServer } from "../../../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../../../runtime/node-api/request/index.js";
import { sessionPrincipalFixture } from "../../testing/session-principal.js";

export const operatorToken = randomBytes(32).toString("base64url");

/** A Node on the protocol versions `supportedProtocolVersions` lists, or on the real window when it names none. */
export const serveWindow = (supportedProtocolVersions?: readonly string[]) =>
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

export const serve = serveWindow();

export type Served = Effect.Success<typeof serve>;

export const operatorBearer = [
  ["authorization", `Bearer ${operatorToken}`],
] as const;

/** Every table a mutation writes: its receipt, its journal events and its revision row. */
export const rows = ({ fixture }: Served) => {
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

export const createSession = (served: Served, commandId: string) => ({
  method: "session.create",
  parameters: {
    commandId,
    expectedRevision: "0",
    workspaceId: served.fixture.workspaceId,
  },
});

/** A raw request whose client claims `protocolVersion`, whatever that holds. */
export const postClaiming = (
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
