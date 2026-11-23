import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "@maiaos/protocol";
import {
  Effect,
  type FileSystem,
  Layer,
  type Path,
  type Scope,
  Semaphore,
} from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  makePairingDatabaseOperations,
  makePanelSessions,
} from "../../../pairing/index.js";
import { makeObservationCommitSignal } from "../../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../../testing/database.js";
import {
  freePort,
  listenersSince,
  listeningAddresses,
} from "../../../testing/listeners.js";
import { NodeApiServer } from "../index.js";
import {
  nextClose,
  nextFrame,
  subscribe,
  token,
} from "../testing/observation-socket.js";
import { input } from "../testing/server-fixture.js";

import { makePanelAssets } from "./assets.js";

// APP-2.3r (#389): the local web panel on the real Node API server, with the
// real pairing store over an in-memory database and the real journal commit
// signal. The operator's executor is the shared fixture double, which answers
// the operator's bearer alone.

vi.setConfig({ testTimeout: 30_000 });

const OPERATOR = "actor_local_user";
const REACH_ADDRESS = "127.0.0.2";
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

const openNode = (
  database: Database,
  options: { readonly panel?: boolean; readonly reach?: boolean } = {},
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
      database: {
        ...base.database,
        observationCommits: yield* makeObservationCommitSignal(database),
      },
      ...(options.panel === false
        ? {}
        : {
            panel: {
              assets: yield* makePanelAssets(build),
              sessions: makePanelSessions(store, (request) =>
                base.executeRequest(request, token),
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
const mintCode = (node: Node, commandId: string) =>
  Effect.gen(function* () {
    const shown = yield* node.store.previewPairing(OPERATOR, {
      change: { kind: "create", role: "operator" },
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

const signedIn = (node: Node, commandId = "command_pair_1") =>
  Effect.gen(function* () {
    const { code, pairingId } = yield* mintCode(node, commandId);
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
 * upgrade refuses it.
 */
const openPanelSocket = (
  origin: string,
  value: string,
  sent: { readonly host?: string; readonly origin?: string } = {},
) =>
  Effect.callback<NodeWS.WebSocket, { readonly status: number }>((resume) => {
    const socket = new NodeWS.WebSocket(
      `${origin.replace(/^http:/u, "ws:")}/panel/api/observations?ticket=${value}`,
      NODE_API_WEBSOCKET_PROTOCOL,
      {
        ...(sent.host === undefined ? {} : { headers: { host: sent.host } }),
        origin: sent.origin ?? origin,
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
