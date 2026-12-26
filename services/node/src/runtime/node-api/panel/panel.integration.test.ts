import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiObservationFrame,
  PAIRING_AGGREGATE_TYPE,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import {
  Effect,
  type FileSystem,
  Layer,
  type Path,
  References,
  type Scope,
  Semaphore,
} from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  listObservationRecords,
  readEventJournalSnapshot,
} from "../../../events/index.js";
import { resolvePairedPersonContext } from "../../../invocation-context/index.js";
import {
  makePairingDatabaseOperations,
  makePanelSessions,
  resolvePairedCredential,
} from "../../../pairing/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
} from "../../../session/stream/index.js";
import { makeObservationCommitSignal } from "../../../storage/journal/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import {
  freePort,
  listenersSince,
  listeningAddresses,
} from "../../../testing/processes/index.js";
import { NodeApiServer } from "../index.js";
import {
  nextClose,
  nextFrame,
  openWebSocket,
  subscribe,
  token,
} from "../testing/observation-socket.js";
import { input } from "../testing/server-fixture.js";
import {
  ATTACHED_SESSION,
  attachThroughSdk,
  attachWithToken,
  nextEvent,
} from "../testing/session-attach.js";

import { makePanelAssets } from "./assets.js";

// APP-2.3r (#389): the local web panel on the real Node API server, with the
// real pairing store over an in-memory database and the real journal commit
// signal. The operator's executor is the shared fixture double, which answers
// the operator's bearer alone.

vi.setConfig({ testTimeout: 30_000 });

const OPERATOR = "actor_local_user";
const REACH_ADDRESS = "127.0.0.2";
// The one extra origin a reverse proxy on the operator's private network
// presents: the Host and the Origin a browser of that address sends.
const REMOTE_HOST = "panel.example.internal";
const REMOTE_ORIGIN = `https://${REMOTE_HOST}`;
const NOW = Date.parse("2026-11-22T10:00:00.000Z");

let build: string;
beforeAll(() => {
  build = mkdtempSync(join(tmpdir(), "maia-panel-build-"));
  mkdirSync(join(build, "assets"));
  writeFileSync(
    join(build, "index.html"),
    "<!doctype html><title>panel</title>",
  );
  writeFileSync(join(build, "assets", "main-abc123.js"), "export {};");
});
afterAll(() => {
  rmSync(build, { force: true, recursive: true });
});

/** A 32-byte secret in canonical base64url, as the Node's mint makes, but predictable. */
const makeMint = () => {
  let counter = 0;
  return {
    id: () => `pairing_${String((counter += 1))}`,
    secret: () => Buffer.alloc(32, (counter += 1)).toString("base64url"),
  };
};

type Reply = {
  readonly body: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly status: number;
};

/** A header to send; an empty value drops a default one. */
type Header = readonly [name: string, value: string];

type Sent = {
  readonly body?: string;
  readonly headers?: readonly Header[];
  readonly method?: string;
  readonly path: string;
};

/** One raw HTTP request, so a test sets Host, Origin and Cookie itself; the listener's own origin and host by default. */
const send = (origin: string, sent: Sent) =>
  Effect.callback<Reply, Error>((resume) => {
    const { host, hostname, port } = new URL(origin);
    const headers = new Map<string, string>([
      ["host", host],
      ["origin", origin],
      ...(sent.headers ?? []),
    ]);
    // The path goes out as written: a URL would resolve its dot segments first.
    const request = httpRequest({
      headers: Object.fromEntries(
        [...headers].filter(([, value]) => value !== ""),
      ),
      hostname,
      method: sent.method ?? "GET",
      path: sent.path,
      port,
    });
    request.once("error", (error) => {
      resume(Effect.fail(error));
    });
    request.once("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => {
        resume(
          Effect.succeed({
            body: Buffer.concat(chunks).toString("utf8"),
            headers: response.headers,
            status: response.statusCode ?? 0,
          }),
        );
      });
    });
    request.end(sent.body);
  });

const operation = JSON.stringify({
  kind: "request",
  messageId: "request_panel_01",
  payload: {
    method: "project.list",
    parameters: { afterCursor: "0", limit: 1 },
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

type Session = { readonly cookie: string; readonly session: string };

const JSON_CONTENT: Header = ["content-type", "application/json"];
const cookieOf = (session: Session): Header => [
  "cookie",
  `maia-panel=${session.cookie}`,
];
const headerOf = (session: Session): Header => [
  "x-maia-panel-session",
  session.session,
];
const factors = (session: Session): readonly Header[] => [
  cookieOf(session),
  headerOf(session),
];

const operate = (
  origin: string,
  headers: readonly Header[],
  path = "/panel/api/operations",
) =>
  send(origin, {
    body: operation,
    headers: [JSON_CONTENT, ...headers],
    method: "POST",
    path,
  });

type Database = ReturnType<typeof makeSessionTestDatabase>;

/** One stored Session and the real item streams over it, for `session.attach`. */
const attachInput = (database: Database) =>
  Effect.gen(function* () {
    database
      .prepare(
        `INSERT INTO sessions(
          session_id, workspace_id, workspace_revision, runtime, profile,
          state, revision, created_at, updated_at
        ) VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
      )
      .run(ATTACHED_SESSION, sessionTestRecordedAt, sessionTestRecordedAt);
    const store = makeSessionStreamDatabaseOperations(
      database,
      yield* Semaphore.make(1),
    );
    const hub = yield* makeSessionStreamHub({
      epoch: "instance_panel_attach",
      store,
    });
    return { hub, sessionExists: store.sessionStreamSessionExists };
  });

/** What the executor of a panel operation sees of its request: the authority kind on its span and on its log annotations. */
type Seen = { readonly annotation: unknown; readonly attribute: unknown };

const seeing = <TValue, TError, TRequirements>(
  seen: Seen[],
  effect: Effect.Effect<TValue, TError, TRequirements>,
) =>
  Effect.gen(function* () {
    const { attributes } = yield* Effect.orDie(Effect.currentSpan);
    const annotations = yield* References.CurrentLogAnnotations;
    seen.push({
      annotation: annotations.panelAuthority,
      attribute: attributes.get("panelAuthority"),
    });
    return yield* effect;
  });

const openNode = (
  database: Database,
  options: {
    readonly attach?: boolean;
    readonly origin?: string;
    readonly paired?: boolean;
    readonly panel?: boolean;
    readonly reach?: boolean;
    readonly seen?: Seen[];
  } = {},
) =>
  Effect.gen(function* () {
    const store = makePairingDatabaseOperations(
      database,
      yield* Semaphore.make(1),
      makeMint(),
    );
    const base = input();
    const serverInput = {
      ...base,
      ...(options.attach === true
        ? { attach: yield* attachInput(database) }
        : {}),
      ...(options.paired === true
        ? { resolvePairedCredential: resolvePairedCredential(store) }
        : {}),
      database: {
        listObservationRecords: (page: {
          readonly afterCursor: string;
          readonly limit: number;
        }) => Effect.sync(() => listObservationRecords(database, page)),
        observationCommits: yield* makeObservationCommitSignal(database),
        readEventJournalSnapshot: (
          identities: readonly {
            readonly aggregateId: string;
            readonly aggregateType: string;
          }[],
        ) => Effect.sync(() => readEventJournalSnapshot(database, identities)),
      },
      ...(options.panel === false
        ? {}
        : {
            panel: {
              assets: yield* makePanelAssets(build),
              ...(options.origin === undefined
                ? {}
                : { origin: options.origin }),
              sessions: makePanelSessions(
                store,
                (request) =>
                  options.seen === undefined
                    ? base.executeRequest(request, token)
                    : seeing(options.seen, base.executeRequest(request, token)),
                resolvePairedPersonContext("Ada"),
              ),
            },
          }),
    };
    const service = yield* NodeApiServer;
    const loopback = yield* service.acquire(serverInput);
    const reach =
      options.reach === true
        ? yield* service.acquireReach(serverInput, {
            address: REACH_ADDRESS,
            port: yield* Effect.promise(() => freePort(REACH_ADDRESS)),
          })
        : undefined;
    return { loopback: loopback.origin, reach: reach?.origin, store };
  });

type Node = Effect.Success<ReturnType<typeof openNode>>;

/** A person on the Node asks for a code, as `maia panel open` does over loopback. */
const mintCode = (
  node: Node,
  commandId: string,
  role: "operator" | "reader" = "operator",
) =>
  Effect.gen(function* () {
    const shown = yield* node.store.previewPairing(OPERATOR, {
      change: { kind: "create", role },
      commandId,
    });
    const receipt = yield* node.store.confirmPairing(OPERATOR, shown);
    return { code: receipt.code ?? "", pairingId: receipt.pairingId };
  });

const revoke = (node: Node, pairingId: string) =>
  Effect.gen(function* () {
    const shown = yield* node.store.previewPairing(OPERATOR, {
      change: { kind: "revoke", pairingId },
      commandId: "command_revoke_1",
    });
    yield* node.store.confirmPairing(OPERATOR, shown);
  });

const signIn = (origin: string, code: string) =>
  send(origin, {
    body: JSON.stringify({ code }),
    headers: [JSON_CONTENT],
    method: "POST",
    path: "/panel/session",
  });

const signedIn = (
  node: Node,
  commandId = "command_pair_1",
  role: "operator" | "reader" = "operator",
) =>
  Effect.gen(function* () {
    const { code, pairingId } = yield* mintCode(node, commandId, role);
    const reply = yield* signIn(node.loopback, code);
    expect(reply.status).toBe(200);
    const cookie = /^maia-panel=([^;]+);/u.exec(
      String(reply.headers["set-cookie"]),
    )?.[1];
    const { session } = JSON.parse(reply.body) as { session: string };
    return { cookie: cookie ?? "", pairingId, session };
  });

const ticket = (origin: string, session: Session) =>
  send(origin, {
    headers: factors(session),
    method: "POST",
    path: "/panel/api/observation-ticket",
  }).pipe(
    Effect.map((reply) => ({
      status: reply.status,
      ticket:
        reply.status === 200
          ? (JSON.parse(reply.body) as { ticket: string }).ticket
          : "",
    })),
  );

/**
 * Opens the panel's observation socket as a browser does: its own origin, the
 * ticket in the query. A test passes another `origin` or `host` to prove the
 * upgrade refuses it, or an empty `origin` to send the upgrade with no Origin
 * header at all.
 */
const openPanelSocket = (
  origin: string,
  value: string,
  sent: { readonly host?: string; readonly origin?: string } = {},
) =>
  Effect.callback<NodeWS.WebSocket, { readonly status: number }>((resume) => {
    const sentOrigin = sent.origin ?? origin;
    const socket = new NodeWS.WebSocket(
      `${origin.replace(/^http:/u, "ws:")}/panel/api/observations?ticket=${value}`,
      NODE_API_WEBSOCKET_PROTOCOL,
      {
        ...(sent.host === undefined ? {} : { headers: { host: sent.host } }),
        ...(sentOrigin === "" ? {} : { origin: sentOrigin }),
      },
    );
    socket.once("open", () => {
      resume(Effect.succeed(socket));
    });
    socket.once("unexpected-response", (_request, response) => {
      resume(Effect.fail({ status: response.statusCode ?? 0 }));
      socket.terminate();
    });
    socket.once("error", () => {
      resume(Effect.fail({ status: 0 }));
    });
  });

const runNode = <TValue, TError>(
  program: (
    database: Database,
  ) => Effect.Effect<
    TValue,
    TError,
    FileSystem.FileSystem | NodeApiServer | Path.Path | Scope.Scope
  >,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const database = makeSessionTestDatabase();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          database.close();
        }),
      );
      return yield* program(database);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeApiServer.layer,
          NodeFileSystem.layer,
          NodePath.layer,
          TestClock.layer(),
        ),
      ),
    ),
  );

describe("panel sign-in (#389)", () => {
  it("redeems a code once for an HttpOnly, SameSite=Strict cookie on /panel/ and a session value", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const { code } = yield* mintCode(node, "command_pair_1");
        const first = yield* signIn(node.loopback, code);
        expect(first.status).toBe(200);
        expect(first.headers["set-cookie"]).toEqual([
          expect.stringMatching(
            /^maia-panel=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/panel\/; Max-Age=43200$/u,
          ),
        ]);
        expect(JSON.parse(first.body)).toMatchObject({
          clientId: expect.stringMatching(/^panel_/u),
          expiresAt: "2026-11-22T22:00:00.000Z",
          role: "operator",
          session: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
        });
        expect(first.body).not.toContain(code);
        const again = yield* signIn(node.loopback, code);
        expect(again.status).toBe(401);
      }),
    );
  });

  it("refuses a code past its 10 minutes", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const { code } = yield* mintCode(node, "command_pair_1");
        yield* TestClock.adjust("10 minutes");
        expect((yield* signIn(node.loopback, code)).status).toBe(401);
      }),
    );
  });

  it("refuses a sign-in from a foreign origin or without one", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const { code } = yield* mintCode(node, "command_pair_1");
        const body = JSON.stringify({ code });
        const foreign = yield* send(node.loopback, {
          body,
          headers: [JSON_CONTENT, ["origin", "http://127.0.0.1:1"]],
          method: "POST",
          path: "/panel/session",
        });
        expect(foreign.status).toBe(401);
        const none = yield* send(node.loopback, {
          body,
          headers: [JSON_CONTENT, ["origin", ""]],
          method: "POST",
          path: "/panel/session",
        });
        expect(none.status).toBe(401);
        expect((yield* signIn(node.loopback, code)).status).toBe(200);
      }),
    );
  });
});

describe("panel operations (#389)", () => {
  it("runs an operation with both factors from the listener's own origin and host", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const reply = yield* operate(node.loopback, factors(session));
        expect(reply.status).toBe(200);
        expect(JSON.parse(reply.body)).toMatchObject({
          correlationId: "request_panel_01",
          payload: { ok: true, result: { method: "project.list" } },
        });
      }),
    );
  });

  it("refuses the cookie alone, the header alone, a foreign origin and a foreign host", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const both = factors(session);
        const refused: (readonly Header[])[] = [
          [cookieOf(session)],
          [headerOf(session)],
          [...both, ["origin", "http://127.0.0.1:1"]],
          [...both, ["host", "localhost:1"]],
          [...both, ["host", `localhost:${new URL(node.loopback).port}`]],
        ];
        const statuses = yield* Effect.forEach(refused, (headers) =>
          Effect.map(operate(node.loopback, headers), (reply) => reply.status),
        );
        expect(statuses).toEqual([401, 401, 401, 401, 401]);
      }),
    );
  });

  it("still refuses a browser request on the existing operation path with both factors", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const withOrigin = yield* operate(
          node.loopback,
          factors(session),
          "/api/v1/operations",
        );
        expect(withOrigin.status).toBe(401);
        const withBearer = yield* operate(
          node.loopback,
          [
            ...factors(session),
            ["authorization", `Bearer ${token}`],
            ["origin", ""],
          ],
          "/api/v1/operations",
        );
        expect(withBearer.status).toBe(401);
      }),
    );
  });
});

describe("panel revocation (#389)", () => {
  it("refuses a revoked pairing's next request and next upgrade, and closes its open socket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const first = yield* ticket(node.loopback, session);
        const spare = yield* ticket(node.loopback, session);
        expect([first.status, spare.status]).toEqual([200, 200]);
        const socket = yield* openPanelSocket(node.loopback, first.ticket);
        const snapshot = nextFrame(socket);
        subscribe(socket, { credential: first.ticket });
        expect((yield* Effect.promise(() => snapshot)).kind).not.toBe("error");
        const closed = nextClose(socket);
        yield* revoke(node, session.pairingId);
        expect(yield* Effect.promise(() => closed)).toEqual({
          code: 4403,
          reason: "policy_revoked",
        });
        expect((yield* operate(node.loopback, factors(session))).status).toBe(
          401,
        );
        const upgrade = yield* Effect.flip(
          openPanelSocket(node.loopback, spare.ticket),
        );
        expect(upgrade.status).toBe(401);
      }),
    );
  });

  it("signs out with DELETE, which revokes the pairing and closes the socket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const issued = yield* ticket(node.loopback, session);
        const socket = yield* openPanelSocket(node.loopback, issued.ticket);
        const snapshot = nextFrame(socket);
        subscribe(socket, { credential: issued.ticket });
        yield* Effect.promise(() => snapshot);
        const closed = nextClose(socket);
        const signOut = yield* send(node.loopback, {
          headers: factors(session),
          method: "DELETE",
          path: "/panel/session",
        });
        expect(signOut.status).toBe(200);
        expect(String(signOut.headers["set-cookie"])).toContain("Max-Age=0");
        expect((yield* Effect.promise(() => closed)).code).toBe(4403);
        expect((yield* operate(node.loopback, factors(session))).status).toBe(
          401,
        );
        expect(
          (yield* node.store.showPairings).find(
            (pairing) => pairing.pairingId === session.pairingId,
          )?.state,
        ).toBe("revoked");
      }),
    );
  });

  it("spends a ticket once and refuses the operator's bearer on a panel socket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const issued = yield* ticket(node.loopback, session);
        const socket = yield* openPanelSocket(node.loopback, issued.ticket);
        const closed = nextClose(socket);
        subscribe(socket, { credential: token });
        expect((yield* Effect.promise(() => closed)).code).toBe(4401);
        const reused = yield* Effect.flip(
          openPanelSocket(node.loopback, issued.ticket),
        );
        expect(reused.status).toBe(401);
      }),
    );
  });
});

/** The cursor a snapshot frame checkpoints. */
const cursorOf = (frame: NodeApiObservationFrame) =>
  frame.kind === "snapshot" ? frame.checkpoint.cursor : "";

/** The reset a resume answers with, and the close that follows it. */
const resumeAnswer = (
  socket: NodeWS.WebSocket,
  credential: string,
  afterCursor: string,
) =>
  Effect.promise(async () => {
    const frame = nextFrame(socket);
    const closed = nextClose(socket);
    subscribe(socket, { afterCursor, credential });
    const reset = await frame;
    const { code } = await closed;
    return {
      close: code,
      reason: reset.kind === "reset" ? reset.data.reason : reset.kind,
    };
  });

describe("panel observation cursors (AUTH)", () => {
  it("resumes neither a cursor the operator's bearer was issued on a panel socket nor a panel's cursor on the operator's socket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const operatorSocket = yield* Effect.promise(() =>
          openWebSocket(node.loopback),
        );
        const operatorSnapshot = nextFrame(operatorSocket);
        subscribe(operatorSocket);
        const operatorCursor = cursorOf(
          yield* Effect.promise(() => operatorSnapshot),
        );
        operatorSocket.close();
        const session = yield* signedIn(node);
        const first = yield* ticket(node.loopback, session);
        const panelSocket = yield* openPanelSocket(node.loopback, first.ticket);
        const panelSnapshot = nextFrame(panelSocket);
        subscribe(panelSocket, { credential: first.ticket });
        const panelCursor = cursorOf(
          yield* Effect.promise(() => panelSnapshot),
        );
        panelSocket.close();
        expect([operatorCursor, panelCursor]).not.toContain("");
        const reset = {
          close: NODE_API_WEBSOCKET_CLOSE_CODES.cursorResetRequired,
          reason: "principal_changed",
        };
        const second = yield* ticket(node.loopback, session);
        expect(
          yield* resumeAnswer(
            yield* openPanelSocket(node.loopback, second.ticket),
            second.ticket,
            operatorCursor,
          ),
        ).toEqual(reset);
        expect(
          yield* resumeAnswer(
            yield* Effect.promise(() => openWebSocket(node.loopback)),
            token,
            panelCursor,
          ),
        ).toEqual(reset);
      }),
    );
  });
});

describe("panel origin and host guards (#389)", () => {
  it("refuses sign-out and a ticket from a foreign origin or host, and keeps the session", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const both = factors(session);
        const foreign: (readonly Header[])[] = [
          [...both, ["origin", "http://127.0.0.1:1"]],
          [...both, ["host", "localhost:1"]],
        ];
        const statuses = yield* Effect.forEach(foreign, (headers) =>
          Effect.all([
            send(node.loopback, {
              headers,
              method: "DELETE",
              path: "/panel/session",
            }),
            send(node.loopback, {
              headers,
              method: "POST",
              path: "/panel/api/observation-ticket",
            }),
          ]).pipe(
            Effect.map((replies) => replies.map((reply) => reply.status)),
          ),
        );
        expect(statuses).toEqual([
          [401, 401],
          [401, 401],
        ]);
        expect((yield* operate(node.loopback, both)).status).toBe(200);
        expect(
          (yield* node.store.showPairings).find(
            (pairing) => pairing.pairingId === session.pairingId,
          )?.state,
        ).not.toBe("revoked");
      }),
    );
  });

  it("refuses a panel socket upgrade from a foreign origin or host, even with a fresh ticket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const fromOrigin = yield* ticket(node.loopback, session);
        const refusedOrigin = yield* Effect.flip(
          openPanelSocket(node.loopback, fromOrigin.ticket, {
            origin: "http://127.0.0.1:1",
          }),
        );
        const fromHost = yield* ticket(node.loopback, session);
        const refusedHost = yield* Effect.flip(
          openPanelSocket(node.loopback, fromHost.ticket, {
            host: "localhost:1",
          }),
        );
        // A malformed or foreign upgrade answers 400, as the Node's other
        // upgrade refusals do, before the Node spends the ticket: the same ticket
        // still opens the socket from the Node's own origin and host.
        expect([refusedOrigin.status, refusedHost.status]).toEqual([400, 400]);
        const opened = yield* openPanelSocket(node.loopback, fromHost.ticket);
        opened.close();
      }),
    );
  });
});

/** The Host and Origin a browser of the configured origin sends; later headers override them. */
const viaRemote = (headers: readonly Header[] = []): readonly Header[] => [
  ["host", REMOTE_HOST],
  ["origin", REMOTE_ORIGIN],
  ...headers,
];

const signInVia = (
  listener: string,
  code: string,
  headers: readonly Header[],
) =>
  send(listener, {
    body: JSON.stringify({ code }),
    headers: [JSON_CONTENT, ...headers],
    method: "POST",
    path: "/panel/session",
  });

const SECURE_COOKIE =
  /^maia-panel=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/panel\/; Secure; Max-Age=43200$/u;

/** A sign-in through the configured origin: its session and the cookie the Node set. */
const signedInRemote = (
  node: Node,
  commandId = "command_pair_remote",
  role: "operator" | "reader" = "operator",
) =>
  Effect.gen(function* () {
    const { code, pairingId } = yield* mintCode(node, commandId, role);
    const reply = yield* signInVia(node.loopback, code, viaRemote());
    expect(reply.status).toBe(200);
    const setCookie = String(reply.headers["set-cookie"]);
    const cookie = /^maia-panel=([^;]+);/u.exec(setCookie)?.[1];
    const { session } = JSON.parse(reply.body) as { session: string };
    return { cookie: cookie ?? "", pairingId, session, setCookie };
  });

const ticketVia = (node: Node, session: Session, headers: readonly Header[]) =>
  send(node.loopback, {
    headers: [...headers, ...factors(session)],
    method: "POST",
    path: "/panel/api/observation-ticket",
  });

/** Opens the Node's own observation socket, as the CLI and the SDK do, but with a Host of the test's choosing. */
const openNodeSocket = (origin: string, host: string) =>
  Effect.callback<NodeWS.WebSocket, { readonly status: number }>((resume) => {
    const socket = new NodeWS.WebSocket(
      `${origin.replace(/^http:/u, "ws:")}/api/v1/observations`,
      NODE_API_WEBSOCKET_PROTOCOL,
      { headers: { host } },
    );
    socket.once("open", () => {
      resume(Effect.succeed(socket));
    });
    socket.once("unexpected-response", (_request, response) => {
      resume(Effect.fail({ status: response.statusCode ?? 0 }));
      socket.terminate();
    });
    socket.once("error", () => {
      resume(Effect.fail({ status: 0 }));
    });
  });

describe("panel remote origin: off by default", () => {
  it("refuses the remote Host and Origin on every panel route while no origin is configured", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node);
        const { code } = yield* mintCode(node, "command_pair_2");
        const remote = viaRemote();
        const statuses = yield* Effect.all([
          signInVia(node.loopback, code, remote),
          operate(node.loopback, [...remote, ...factors(session)]),
          ticketVia(node, session, remote),
          send(node.loopback, { headers: remote, path: "/panel/" }),
          send(node.loopback, {
            headers: [
              ["host", REMOTE_HOST],
              ["origin", ""],
            ],
            path: "/panel/",
          }),
        ]).pipe(Effect.map((replies) => replies.map(({ status }) => status)));
        expect(statuses).toEqual([401, 401, 401, 401, 401]);
        const issued = yield* ticket(node.loopback, session);
        const upgrade = yield* Effect.flip(
          openPanelSocket(node.loopback, issued.ticket, {
            host: REMOTE_HOST,
            origin: REMOTE_ORIGIN,
          }),
        );
        expect(upgrade.status).toBe(400);
        // Nothing above spent the code: the listener's own origin still redeems it.
        expect((yield* signIn(node.loopback, code)).status).toBe(200);
      }),
    );
  });
});

describe("panel remote origin: configured", () => {
  it("signs in through the configured origin with a Secure cookie, and a loopback sign-in keeps its cookie as it was", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const remote = yield* signedInRemote(node);
        expect(remote.setCookie).toMatch(SECURE_COOKIE);
        const { code } = yield* mintCode(node, "command_pair_local");
        const local = yield* signIn(node.loopback, code);
        expect(local.status).toBe(200);
        expect(String(local.headers["set-cookie"])).toMatch(
          /^maia-panel=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/panel\/; Max-Age=43200$/u,
        );
      }),
    );
  });

  it("does not trust forwarding headers: they neither admit a foreign Host nor make a loopback cookie Secure", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const { code } = yield* mintCode(node, "command_pair_1");
        const forwarded: readonly Header[] = [
          ["x-forwarded-host", REMOTE_HOST],
          ["x-forwarded-proto", "https"],
          ["x-forwarded-for", "127.0.0.1"],
          ["forwarded", `host=${REMOTE_HOST};proto=https`],
        ];
        const foreign = yield* signInVia(node.loopback, code, [
          ["host", "other.example.internal"],
          ["origin", "https://other.example.internal"],
          ...forwarded,
        ]);
        expect(foreign.status).toBe(401);
        const local = yield* signInVia(node.loopback, code, forwarded);
        expect(local.status).toBe(200);
        expect(String(local.headers["set-cookie"])).not.toContain("Secure");
      }),
    );
  });

  it("runs an operation, serves the page and answers a ticket for the exact Host and Origin", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const session = yield* signedInRemote(node);
        const reply = yield* operate(node.loopback, [
          ...viaRemote(),
          ...factors(session),
        ]);
        expect(reply.status).toBe(200);
        expect(JSON.parse(reply.body)).toMatchObject({
          correlationId: "request_panel_01",
          payload: { ok: true, result: { method: "project.list" } },
        });
        expect((yield* ticketVia(node, session, viaRemote())).status).toBe(200);
        // A navigation sends no Origin; a same-origin fetch sends the configured one.
        const navigation = yield* send(node.loopback, {
          headers: [
            ["host", REMOTE_HOST],
            ["origin", ""],
          ],
          path: "/panel/",
        });
        const fetched = yield* send(node.loopback, {
          headers: viaRemote(),
          path: "/panel/assets/main-abc123.js",
        });
        expect([navigation.status, fetched.status]).toEqual([200, 200]);
        expect(navigation.body).toContain("<title>panel</title>");
      }),
    );
  });

  it("opens the panel's observation socket from the exact Host and Origin, and closes it when the session signs out", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const session = yield* signedInRemote(node);
        const issued = yield* ticketVia(node, session, viaRemote());
        const { ticket: value } = JSON.parse(issued.body) as { ticket: string };
        const socket = yield* openPanelSocket(node.loopback, value, {
          host: REMOTE_HOST,
          origin: REMOTE_ORIGIN,
        });
        const snapshot = nextFrame(socket);
        subscribe(socket, { credential: value });
        expect((yield* Effect.promise(() => snapshot)).kind).not.toBe("error");
        const closed = nextClose(socket);
        const signOut = yield* send(node.loopback, {
          headers: [...viaRemote(), ...factors(session)],
          method: "DELETE",
          path: "/panel/session",
        });
        expect(signOut.status).toBe(200);
        expect(String(signOut.headers["set-cookie"])).toBe(
          "maia-panel=; HttpOnly; SameSite=Strict; Path=/panel/; Secure; Max-Age=0",
        );
        expect((yield* Effect.promise(() => closed)).code).toBe(4403);
      }),
    );
  });

  it("clears a loopback session's cookie without Secure", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const session = yield* signedIn(node);
        const signOut = yield* send(node.loopback, {
          headers: factors(session),
          method: "DELETE",
          path: "/panel/session",
        });
        expect(signOut.status).toBe(200);
        expect(String(signOut.headers["set-cookie"])).toBe(
          "maia-panel=; HttpOnly; SameSite=Strict; Path=/panel/; Max-Age=0",
        );
      }),
    );
  });
});

describe("panel remote origin: traces", () => {
  it("marks the spans and logs of a panel request with the kind of authority it matched, never the origin", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const seen: Seen[] = [];
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN, seen });
        const session = yield* signedIn(node);
        // A request the reverse proxy forwards arrives on the loopback listener
        // from 127.0.0.1, like one from this machine.
        const statuses = yield* Effect.all([
          operate(node.loopback, [...viaRemote(), ...factors(session)]),
          operate(node.loopback, factors(session)),
        ]).pipe(Effect.map((replies) => replies.map(({ status }) => status)));
        expect(statuses).toEqual([200, 200]);
        expect(seen).toEqual([
          { annotation: "configured", attribute: "configured" },
          { annotation: "own", attribute: "own" },
        ]);
        expect(JSON.stringify(seen)).not.toContain(REMOTE_HOST);
      }),
    );
  });
});

/** Host and Origin pairs a browser sends from an address other than the configured origin. */
const NEAR_MISSES: readonly (readonly [host: string, origin: string])[] = [
  ["panel.example.internal:8443", "https://panel.example.internal:8443"],
  ["panel.example.internal:443", "https://panel.example.internal:443"],
  ["a.panel.example.internal", "https://a.panel.example.internal"],
  ["panel.example.internal.evil", "https://panel.example.internal.evil"],
  ["evilpanel.example.internal", "https://evilpanel.example.internal"],
  ["example.internal", "https://example.internal"],
  ["PANEL.EXAMPLE.INTERNAL", "https://PANEL.EXAMPLE.INTERNAL"],
  ["panel.example.internal.", "https://panel.example.internal."],
  ["panel.example.internal", "http://panel.example.internal"],
  ["panel.example.internal", "https://panel.example.internal/"],
  ["panel.example.internal", "https://panel.example.internal:443"],
  ["panel.example.internal", "null"],
  ["panel.example.internal:", "https://panel.example.internal:"],
  [
    "panel.example.internal@evil.example.internal",
    "https://panel.example.internal@evil.example.internal",
  ],
];

describe("panel remote origin: exact match only", () => {
  it("refuses a near-miss Host and Origin pair on every route, and spends no code", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const session = yield* signedIn(node);
        const { code } = yield* mintCode(node, "command_pair_2");
        const refused = yield* Effect.forEach(NEAR_MISSES, ([host, origin]) => {
          const headers: readonly Header[] = [
            ["host", host],
            ["origin", origin],
          ];
          return Effect.all([
            signInVia(node.loopback, code, headers),
            operate(node.loopback, [...headers, ...factors(session)]),
            ticketVia(node, session, headers),
            send(node.loopback, {
              headers: [...headers, ...factors(session)],
              method: "DELETE",
              path: "/panel/session",
            }),
          ]).pipe(Effect.map((replies) => replies.map(({ status }) => status)));
        });
        expect(refused).toEqual(NEAR_MISSES.map(() => [401, 401, 401, 401]));
        // A page or file takes no Origin, so its Host alone decides.
        const pages = yield* Effect.forEach(
          NEAR_MISSES.map(([host]) => host).filter(
            (host) => host !== REMOTE_HOST,
          ),
          (host) =>
            Effect.map(
              send(node.loopback, {
                headers: [
                  ["host", host],
                  ["origin", ""],
                ],
                path: "/panel/",
              }),
              ({ status }) => status,
            ),
        );
        expect(pages.every((status) => status === 401)).toBe(true);
        // The session is intact and the code is unspent: the exact origin still works.
        expect((yield* operate(node.loopback, factors(session))).status).toBe(
          200,
        );
        expect(
          (yield* signInVia(node.loopback, code, viaRemote())).status,
        ).toBe(200);
      }),
    );
  });

  it("refuses a near-miss Host and Origin on the panel's observation upgrade before it spends the ticket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const session = yield* signedInRemote(node);
        const issued = yield* ticketVia(node, session, viaRemote());
        const { ticket: value } = JSON.parse(issued.body) as { ticket: string };
        const statuses = yield* Effect.forEach(NEAR_MISSES, ([host, origin]) =>
          Effect.map(
            Effect.flip(
              openPanelSocket(node.loopback, value, { host, origin }),
            ),
            ({ status }) => status,
          ),
        );
        expect(statuses).toEqual(NEAR_MISSES.map(() => 400));
        const opened = yield* openPanelSocket(node.loopback, value, {
          host: REMOTE_HOST,
          origin: REMOTE_ORIGIN,
        });
        opened.close();
      }),
    );
  });
});

describe("panel remote origin: one pair or none", () => {
  it("refuses the right Host with the wrong Origin, the wrong Host with the right Origin, and the two authorities mixed", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const session = yield* signedIn(node);
        const { code } = yield* mintCode(node, "command_pair_2");
        const loopbackHost = new URL(node.loopback).host;
        const pairs: readonly (readonly [host: string, origin: string])[] = [
          [REMOTE_HOST, "https://other.example.internal"],
          [REMOTE_HOST, node.loopback],
          [REMOTE_HOST, "http://other.example.internal"],
          ["other.example.internal", REMOTE_ORIGIN],
          [loopbackHost, REMOTE_ORIGIN],
          [`localhost:${new URL(node.loopback).port}`, REMOTE_ORIGIN],
        ];
        const statuses = yield* Effect.forEach(pairs, ([host, origin]) => {
          const headers: readonly Header[] = [
            ["host", host],
            ["origin", origin],
          ];
          return Effect.all([
            signInVia(node.loopback, code, headers),
            operate(node.loopback, [...headers, ...factors(session)]),
            ticketVia(node, session, headers),
          ]).pipe(Effect.map((replies) => replies.map(({ status }) => status)));
        });
        expect(statuses).toEqual(pairs.map(() => [401, 401, 401]));
        // An API route needs an Origin even from the configured Host.
        const noOrigin = yield* operate(node.loopback, [
          ["host", REMOTE_HOST],
          ["origin", ""],
          ...factors(session),
        ]);
        expect(noOrigin.status).toBe(401);
        const issued = yield* ticket(node.loopback, session);
        const upgrades = yield* Effect.forEach(
          [
            { host: REMOTE_HOST },
            { origin: REMOTE_ORIGIN },
            { host: REMOTE_HOST, origin: "https://other.example.internal" },
          ],
          (sent) =>
            Effect.map(
              Effect.flip(openPanelSocket(node.loopback, issued.ticket, sent)),
              ({ status }) => status,
            ),
        );
        expect(upgrades).toEqual([400, 400, 400]);
        expect((yield* signIn(node.loopback, code)).status).toBe(200);
      }),
    );
  });

  it("refuses the panel's observation upgrade with no Origin, from the configured Host and from the listener's own, before it spends the ticket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const session = yield* signedIn(node);
        const issued = yield* ticket(node.loopback, session);
        // An upgrade is an API call: a navigation sends no Origin, a socket does.
        const upgrades = yield* Effect.forEach(
          [{ host: REMOTE_HOST }, {}],
          (sent) =>
            Effect.map(
              Effect.flip(
                openPanelSocket(node.loopback, issued.ticket, {
                  ...sent,
                  origin: "",
                }),
              ),
              ({ status }) => status,
            ),
        );
        expect(upgrades).toEqual([400, 400]);
        // Neither spent the ticket: the listener's own Host and Origin still open it.
        const opened = yield* openPanelSocket(node.loopback, issued.ticket);
        opened.close();
      }),
    );
  });
});

describe("panel remote origin: the other routes keep their guard", () => {
  const bearer: readonly Header[] = [
    ["authorization", `Bearer ${token}`],
    ["origin", ""],
  ];

  it("refuses the remote Host on the operation route, the trigger route and the observation socket", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN });
        const control = yield* operate(
          node.loopback,
          bearer,
          "/api/v1/operations",
        );
        expect(control.status).toBe(200);
        const remoteHeaders: readonly (readonly Header[])[] = [
          [...bearer, ["host", REMOTE_HOST]],
          [...bearer, ...viaRemote()],
          [...bearer, ["host", REMOTE_HOST], ["x-forwarded-host", REMOTE_HOST]],
        ];
        const statuses = yield* Effect.forEach(remoteHeaders, (headers) =>
          Effect.all([
            operate(node.loopback, headers, "/api/v1/operations"),
            operate(node.loopback, headers, "/api/v1/triggers/trigger_1"),
          ]).pipe(Effect.map((replies) => replies.map(({ status }) => status))),
        );
        expect(statuses).toEqual(remoteHeaders.map(() => [401, 401]));
        const socket = yield* Effect.flip(
          openNodeSocket(node.loopback, REMOTE_HOST),
        );
        expect(socket.status).toBe(400);
        const own = yield* openNodeSocket(
          node.loopback,
          new URL(node.loopback).host,
        );
        own.close();
      }),
    );
  });
});

describe.skipIf(process.platform !== "linux")(
  "panel remote origin: the private-network listener",
  () => {
    it("serves no /panel/ route with the origin configured, to the remote Host or its own", async () => {
      await runNode((database) =>
        Effect.gen(function* () {
          const node = yield* openNode(database, {
            origin: REMOTE_ORIGIN,
            reach: true,
          });
          const reach = node.reach ?? "";
          const session = yield* signedIn(node);
          const { code } = yield* mintCode(node, "command_pair_2");
          const own: readonly Header[] = [];
          const sends = [viaRemote(), own].flatMap((headers) => [
            send(reach, {
              headers: [...headers, ["origin", ""]],
              path: "/panel/",
            }),
            signInVia(reach, code, headers),
            send(reach, {
              headers: [...headers, ...factors(session)],
              method: "POST",
              path: "/panel/api/observation-ticket",
            }),
            operate(reach, [...headers, ...factors(session)]),
          ]);
          const statuses = yield* Effect.all(sends).pipe(
            Effect.map((replies) => replies.map(({ status }) => status)),
          );
          // Per Host, a page, a sign-in, a ticket and an operation. The remote
          // Host fails the listener's Host check (401). The listener's own Host
          // with no Origin finds no /panel/ page (400), and its calls carry an
          // Origin, which this listener never admits (401).
          expect(statuses).toEqual([401, 401, 401, 401, 400, 401, 401, 401]);
          const issued = yield* ticket(node.loopback, session);
          const upgrade = yield* Effect.flip(
            openPanelSocket(reach, issued.ticket, {
              host: REMOTE_HOST,
              origin: REMOTE_ORIGIN,
            }),
          );
          // Not a panel upgrade here: the Node's own upgrade check refuses the
          // remote Host (400), before a ticket matters. A panel upgrade would
          // answer 401, for a ticket this listener never issued.
          expect(upgrade.status).toBe(400);
          // The loopback listener still redeems the unspent code.
          expect(
            (yield* signInVia(node.loopback, code, viaRemote())).status,
          ).toBe(200);
        }),
      );
    });
  },
);

describe("panel session lifetime (#389)", () => {
  it("survives a Node restart and ends after 12 hours", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const session = yield* Effect.scoped(
          Effect.flatMap(openNode(database), (node) => signedIn(node)),
        );
        const restarted = yield* openNode(database);
        expect(
          (yield* operate(restarted.loopback, factors(session))).status,
        ).toBe(200);
        yield* TestClock.adjust("12 hours");
        expect(
          (yield* operate(restarted.loopback, factors(session))).status,
        ).toBe(401);
      }),
    );
  });
});

describe("panel assets (#389)", () => {
  it("serves the build with the content policy and its cache rules", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const page = yield* send(node.loopback, {
          headers: [["origin", ""]],
          path: "/panel/",
        });
        expect(page.status).toBe(200);
        expect(page.body).toContain("<title>panel</title>");
        expect(
          [
            "cache-control",
            "content-security-policy",
            "content-type",
            "referrer-policy",
            "x-content-type-options",
          ].map((name) => page.headers[name]),
        ).toEqual([
          "no-store",
          "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
          "text/html; charset=utf-8",
          "no-referrer",
          "nosniff",
        ]);
        const script = yield* send(node.loopback, {
          path: "/panel/assets/main-abc123.js",
        });
        expect(script.status).toBe(200);
        expect(script.headers["cache-control"]).toBe(
          "public, max-age=31536000, immutable",
        );
      }),
    );
  });

  it("refuses a path outside the build, a foreign host and a foreign origin", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const sends: readonly Sent[] = [
          { path: "/panel/../secret.txt" },
          { path: "/panel/%2e%2e/secret.txt" },
          { path: "/panel/assets/..%2f..%2fsecret.txt" },
          { headers: [["host", "localhost:1"]], path: "/panel/" },
          { headers: [["origin", "http://127.0.0.1:1"]], path: "/panel/" },
        ];
        const statuses = yield* Effect.forEach(sends, (sent) =>
          Effect.map(send(node.loopback, sent), (reply) => reply.status),
        );
        expect(statuses).toEqual([400, 400, 400, 401, 401]);
      }),
    );
  });

  it("answers 404 with a short text when no panel is installed", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { panel: false });
        const reply = yield* send(node.loopback, { path: "/panel/" });
        expect(reply.status).toBe(404);
        expect(reply.body).toBe(
          "The Maia panel is not installed on this Node.",
        );
      }),
    );
  });
});

describe.skipIf(process.platform !== "linux")("panel listeners (#389)", () => {
  it("listens on loopback alone by default, and the private-network listener refuses /panel/", async () => {
    const before = listeningAddresses();
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* Effect.scoped(
          Effect.gen(function* () {
            const opened = yield* openNode(database);
            expect(listenersSince(before)).toEqual([
              `127.0.0.1:${new URL(opened.loopback).port}`,
            ]);
            return opened;
          }),
        );
        expect(node.reach).toBeUndefined();
        const reached = yield* openNode(database, { reach: true });
        const origin = reached.reach ?? "";
        const { code } = yield* mintCode(reached, "command_pair_1");
        const sends: readonly Sent[] = [
          { headers: [["origin", ""]], path: "/panel/" },
          {
            body: JSON.stringify({ code }),
            headers: [JSON_CONTENT],
            method: "POST",
            path: "/panel/session",
          },
        ];
        const statuses = yield* Effect.forEach(sends, (sent) =>
          Effect.map(send(origin, sent), (reply) => reply.status),
        );
        expect(statuses.every((status) => status >= 400)).toBe(true);
        expect((yield* signIn(reached.loopback, code)).status).toBe(200);
      }),
    );
  });
});

/** The change records an event frame carries; any other frame carries none. */
const recordsOf = (frame: NodeApiObservationFrame) =>
  frame.kind === "event" ? frame.data.records : [];

/** A socket that subscribed with the operator's bearer to one pairing alone, past its snapshot. */
const followPairing = (origin: string, pairingId: string) =>
  Effect.promise(async () => {
    const socket = await openWebSocket(origin);
    const snapshot = nextFrame(socket);
    subscribe(socket, {
      scopes: [
        {
          aggregateId: pairingId,
          aggregateType: PAIRING_AGGREGATE_TYPE,
          kind: "aggregate",
        },
      ],
    });
    await snapshot;
    return socket;
  });

describe("panel change records (OBS-1)", () => {
  it("delivers a pairing's change record to a paired reader, to no subscription of another pairing and to no socket whose credential fails", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database);
        const session = yield* signedIn(node, "command_pair_1", "reader");
        const issued = yield* ticket(node.loopback, session);
        const reader = yield* openPanelSocket(node.loopback, issued.ticket);
        const readerSnapshot = nextFrame(reader);
        subscribe(reader, { credential: issued.ticket });
        yield* Effect.promise(() => readerSnapshot);
        const other = yield* followPairing(node.loopback, session.pairingId);
        const readerFrame = nextFrame(reader);
        const otherFrame = nextFrame(other);

        const minted = yield* mintCode(node, "command_pair_2");
        const [record] = recordsOf(yield* Effect.promise(() => readerFrame));
        expect(record).toMatchObject({
          aggregateId: minted.pairingId,
          aggregateRevision: "1",
          aggregateType: PAIRING_AGGREGATE_TYPE,
        });
        expect(Object.keys(record ?? {}).sort()).toEqual([
          "aggregateId",
          "aggregateRevision",
          "aggregateType",
          "eventCursor",
          "eventType",
          "recordedAt",
          "schemaVersion",
        ]);

        const stranger = yield* Effect.promise(() =>
          openWebSocket(node.loopback),
        );
        const strangerFrames: unknown[] = [];
        stranger.on("message", (frame) => strangerFrames.push(frame));
        const refused = nextClose(stranger);
        subscribe(stranger, { credential: minted.code });
        expect((yield* Effect.promise(() => refused)).code).toBe(4401);
        expect(strangerFrames).toEqual([]);

        yield* revoke(node, session.pairingId);
        expect(
          recordsOf(yield* Effect.promise(() => otherFrame)).map(
            ({ aggregateId }) => aggregateId,
          ),
        ).toEqual([session.pairingId]);
      }),
    );
  });
});

/** Opens a panel socket for `session` and asks to attach to the stored Session. */
const attachThroughPanel = (node: Node, session: Session) =>
  Effect.gen(function* () {
    const issued = yield* ticket(node.loopback, session);
    const socket = yield* openPanelSocket(node.loopback, issued.ticket);
    const event = nextEvent(socket);
    socket.send(
      JSON.stringify({
        authentication: { scheme: "maia.node.bearer/v1", token: issued.ticket },
        kind: "subscribe",
        messageId: "attach_request_01",
        operationId: "session.attach",
        parameters: { sessionId: ATTACHED_SESSION },
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
      }),
    );
    return yield* Effect.promise(() => event);
  });

describe("panel stream roles", () => {
  it("refuses a reader's Session attachment before any item, and attaches an operator's", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { attach: true });
        const reader = yield* signedIn(node, "command_pair_1", "reader");
        expect(yield* attachThroughPanel(node, reader)).toEqual({
          close: NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
        });
        const operator = yield* signedIn(node, "command_pair_2", "operator");
        expect(yield* attachThroughPanel(node, operator)).toEqual({
          frame: "attached",
        });
      }),
    );
  });
});

/** A client that redeemed a code, as `maia node pair redeem` does: its credential and its pairing. */
const pairClient = (
  node: Node,
  commandId: string,
  role: "operator" | "reader",
) =>
  Effect.gen(function* () {
    const { pairingId } = yield* mintCode(node, commandId, role);
    const redeemed = yield* node.store.redeemPairing({
      clientId: `client_${commandId}`,
      commandId: `${commandId}_redeem`,
      pairingId,
    });
    return { credential: redeemed.credential ?? "", pairingId };
  });

describe("paired client Session attach (ROW5)", () => {
  it("streams an operator's paired attachment over the private-network listener and replays after its cursor", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, {
          attach: true,
          paired: true,
          reach: true,
        });
        const { credential } = yield* pairClient(
          node,
          "command_pair_1",
          "operator",
        );
        const reach = node.reach ?? "";
        const first = yield* attachThroughSdk(reach, credential);
        const attached = first.find((frame) => frame.kind === "attached");
        const synchronized = first.find(
          (frame) => frame.kind === "synchronized",
        );
        expect(attached?.data).toMatchObject({
          mode: "snapshot",
          sessionId: ATTACHED_SESSION,
        });
        const epoch = attached?.kind === "attached" ? attached.data.epoch : "";
        const sequence =
          synchronized?.kind === "synchronized"
            ? synchronized.data.sequence
            : -1;
        const resumed = yield* attachThroughSdk(reach, credential, {
          epoch,
          sequence,
        });
        expect(resumed[0]).toMatchObject({
          data: { epoch, mode: "replay" },
          kind: "attached",
        });
      }),
    );
  });

  it("closes a revoked attachment with 4403 while a frame write is pending", async () => {
    const nativeSend = NodeWS.WebSocket.prototype.send;
    const terminate = vi.spyOn(NodeWS.WebSocket.prototype, "terminate");
    let heldWrite = false;
    // Deliver the attached frame, but hold its native completion until close.
    // A live writer would then attempt its next frame during the handshake.
    const send = vi
      .spyOn(NodeWS.WebSocket.prototype, "send")
      .mockImplementation(function (
        this: NodeWS.WebSocket,
        data: Parameters<NodeWS.WebSocket["send"]>[0],
        ...[options, callback]: [
          options?:
            ((error?: Error) => void) | Parameters<NodeWS.WebSocket["send"]>[1],
          callback?: (error?: Error) => void,
        ]
      ) {
        if (
          typeof options === "function" &&
          typeof data === "string" &&
          data.includes('"kind":"attached"')
        ) {
          heldWrite = true;
          const close = this.close.bind(this);
          this.close = (code, reason) => {
            this.close = close;
            close(code, reason);
            options();
          };
          nativeSend.call(this, data, {});
        } else if (typeof options === "function") {
          nativeSend.call(this, data, {}, options);
        } else {
          nativeSend.call(this, data, options ?? {}, callback);
        }
      });
    try {
      await runNode((database) =>
        Effect.gen(function* () {
          const node = yield* openNode(database, {
            attach: true,
            paired: true,
          });
          const operator = yield* pairClient(
            node,
            "command_pair_1",
            "operator",
          );
          const open = yield* attachWithToken(
            node.loopback,
            operator.credential,
          );
          expect(open.event).toEqual({ frame: "attached" });
          expect(heldWrite).toBe(true);
          const closed = nextClose(open.socket);
          yield* revoke(node, operator.pairingId);
          expect(yield* Effect.promise(() => closed)).toEqual({
            code: NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
            reason: "policy_revoked",
          });
          expect(terminate).not.toHaveBeenCalled();
        }),
      );
    } finally {
      send.mockRestore();
      terminate.mockRestore();
    }
  });

  it("refuses a paired reader's attachment, a revoked operator's and a code's before any frame, and closes an operator's open stream on revocation", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const node = yield* openNode(database, { attach: true, paired: true });
        const reader = yield* pairClient(node, "command_pair_1", "reader");
        expect(
          (yield* attachWithToken(node.loopback, reader.credential)).event,
        ).toEqual({ close: NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked });

        const code = yield* mintCode(node, "command_pair_2");
        expect(
          (yield* attachWithToken(node.loopback, code.code)).event,
        ).toEqual({
          close: NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
        });

        const operator = yield* pairClient(node, "command_pair_3", "operator");
        const open = yield* attachWithToken(node.loopback, operator.credential);
        expect(open.event).toEqual({ frame: "attached" });
        const closed = nextClose(open.socket);
        yield* revoke(node, operator.pairingId);
        expect((yield* Effect.promise(() => closed)).code).toBe(
          NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
        );
        expect(
          (yield* attachWithToken(node.loopback, operator.credential)).event,
        ).toEqual({
          close: NODE_API_WEBSOCKET_CLOSE_CODES.authenticationFailed,
        });
      }),
    );
  });
});

const editorList = { method: "editor.list", parameters: {} };
const editorOpen = {
  method: "editor.open",
  parameters: { commandId: "command_editor_open", sessionId: "session_01" },
};

/** Posts one operation with `headers`: a session's factors, and the configured origin's Host and Origin when they say so. */
const postOperation = (
  node: Node,
  payload: object,
  headers: readonly Header[],
) =>
  send(node.loopback, {
    body: JSON.stringify({
      kind: "request",
      messageId: "request_panel_loopback",
      payload,
      protocolVersion: MAIA_PROTOCOL_VERSION,
    }),
    headers: [JSON_CONTENT, ...headers],
    method: "POST",
    path: "/panel/api/operations",
  });

const ROLE_DENIED = {
  payload: { error: { code: SESSION_ROLE_DENIED_ERROR_CODE }, ok: false },
};

describe("panel remote origin: loopback-only operations", () => {
  it("refuses a loopback-only action through the configured origin before it runs, serves an operator its loopback-only reads there, and runs the action from the Node's own origin", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const seen: Seen[] = [];
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN, seen });
        const remote = [
          ...viaRemote(),
          ...factors(yield* signedInRemote(node)),
        ];
        const refused = yield* postOperation(node, editorOpen, remote);
        expect(JSON.parse(refused.body)).toMatchObject(ROLE_DENIED);
        expect(seen).toEqual([]);
        const read = yield* postOperation(node, editorList, remote);
        expect(read.status).toBe(200);
        expect(seen).toHaveLength(1);
        const local = factors(yield* signedIn(node, "command_pair_local"));
        expect((yield* postOperation(node, editorOpen, local)).status).toBe(
          200,
        );
        expect(seen).toHaveLength(2);
      }),
    );
  });

  it("refuses a reader's loopback-only read through the configured origin", async () => {
    await runNode((database) =>
      Effect.gen(function* () {
        const seen: Seen[] = [];
        const node = yield* openNode(database, { origin: REMOTE_ORIGIN, seen });
        const reader = yield* signedInRemote(
          node,
          "command_pair_reader",
          "reader",
        );
        const refused = yield* postOperation(node, editorList, [
          ...viaRemote(),
          ...factors(reader),
        ]);
        expect(JSON.parse(refused.body)).toMatchObject(ROLE_DENIED);
        expect(seen).toEqual([]);
      }),
    );
  });
});
