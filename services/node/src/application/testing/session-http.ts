import { randomBytes } from "node:crypto";

import { localNodeResponseEnvelopeSchema } from "@maiaos/protocol";
import { Effect } from "effect";

import { NodeApiServer } from "../../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../../runtime/node-api/request/index.js";
import { seedSessionTestWorkspace } from "../../testing/database/index.js";

import { sessionPrincipalFixture } from "./session-principal.js";

/** The operator's bearer token of the test Node's HTTP door. */
export const operatorToken = randomBytes(32).toString("base64url");

/** A test Node's HTTP door over the Session principal fixture, with the operator's token. */
/** The fixture's operator and Session executors behind one request executor. */
const executorOf = (fixture: Effect.Success<typeof sessionPrincipalFixture>) =>
  makeLocalNodeRequestExecutor({
    executeControlRequest: (request) => fixture.operator(request),
    localCredential: operatorToken,
    status: () => Effect.die("The operator path is not under test."),
  });

export const serve = Effect.gen(function* () {
  const fixture = yield* sessionPrincipalFixture;
  const server = yield* NodeApiServer;
  const resource = yield* server.acquire({
    cursorSigningKey: randomBytes(32),
    database: fixture.database,
    executeRequest: executorOf(fixture),
    executeSessionRequest: fixture.sessionExecutor,
    instanceId: "instance_s18_http",
    localCredential: operatorToken,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  return { fixture, origin: resource.origin };
}).pipe(Effect.provide(NodeApiServer.layer));

/** The operator's authorization header. */
export const bearer = ["authorization", `Bearer ${operatorToken}`] as const;

const LISTED_SESSIONS = [
  ["session_beta", "workspace_beta", "idle"],
  ["session_alpha", "workspace_alpha", "idle"],
  ["session_beta_second", "workspace_beta", "failed"],
  ["session_alpha_second", "workspace_alpha_other", "failed"],
] as const;

const LISTED_AT = "2026-10-03T00:00:00.000Z";

/** Sessions on two Projects: alpha's two Workspaces and beta's one. */
export const seedListedSessions = (
  fixture: Effect.Success<typeof sessionPrincipalFixture>,
) => {
  ["alpha", "beta", "alpha_other"].forEach((suffix) => {
    seedSessionTestWorkspace(fixture.raw, {
      projectId: suffix === "beta" ? "project_beta" : "project_alpha",
      revision: 1n,
      workspaceId: `workspace_${suffix}`,
    });
  });
  const insert = fixture.raw.prepare(
    `INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (?, ?, 1, 'pi', 'pi-rpc', ?, 1, ?, ?)`,
  );
  LISTED_SESSIONS.forEach(([id, workspaceId, state]) => {
    insert.run(id, workspaceId, state, LISTED_AT, LISTED_AT);
  });
};

/** One operation over the HTTP door with `headers`, answered as the Node's payload. */
export const callOverHttp = (
  origin: string,
  headers: readonly (readonly [string, string])[],
  call: { readonly method: string; readonly parameters: object },
) =>
  Effect.promise(() =>
    fetch(`${origin}/api/v1/operations`, {
      body: JSON.stringify({
        kind: "request",
        messageId: "request_list_scope",
        payload: call,
        protocolVersion: "maia.protocol/v1alpha1",
      }),
      headers: new Headers([
        ["content-type", "application/json"],
        ...headers.map(([name, value]): [string, string] => [name, value]),
      ]),
      method: "POST",
    }).then((response) => response.json()),
  ).pipe(
    Effect.map(
      (response) => localNodeResponseEnvelopeSchema.parse(response).payload,
    ),
  );
