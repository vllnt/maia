import {
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
} from "@maiaos/protocol";
import { PANEL_SESSION_STORAGE_KEY } from "@maiaos/sdk/browser/effect";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  failedWith,
  type FakePage,
  fakePage,
  refused,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import type { ConnectionState } from "../link-state";
import { writeNode } from "../requests";
import { recheckSession } from "../sign-in";

import {
  Connection,
  type ConnectionService,
  makeConnection,
  type Rechecker,
} from "./connection";

/** The kinds the connection's state takes, in order, until `until` holds for the current one. */
const kindsUntil = (
  connection: ConnectionService,
  until: (state: ConnectionState) => boolean,
) => {
  const kinds: string[] = [];
  return new Promise<readonly string[]>((resolve) => {
    const stop = connection.state.subscribe(() => {
      const state = connection.state.current();
      kinds.push(
        state.kind === "reconnecting"
          ? `reconnecting ${String(state.attempt)}`
          : state.kind,
      );
      if (!until(state)) return;
      stop();
      resolve(kinds);
    });
  });
};

/** The connection's check of the session, with 1 ms waits. */
const quickRecheck: Rechecker = (check, wait) =>
  recheckSession(check, wait, "1 millis");

/** Runs a program over the connection of a fake page, and returns the sign-in state it ends in. */
const stateAfter = (
  page: FakePage,
  program: (connection: ConnectionService) => Effect.Effect<unknown>,
) => {
  const connection = makeConnection(page.platform);
  return Effect.runPromise(
    program(connection).pipe(Effect.map(() => connection.status.current())),
  );
};

/** One read of the Node; the answer of the fake fetch decides whether it succeeds. */
const readStatus = ({ client }: ConnectionService) =>
  Effect.ignore(
    Effect.tryPromise(() => client.status({ messageId: "request_web_status" })),
  );

const grant = (sent: Sent) =>
  sent.path === NODE_API_PANEL_SESSION_PATH && sent.method === "POST"
    ? Response.json({ session: "granted" })
    : new Response("", { status: 204 });

describe("the connection of the page", () => {
  it("reads the Node at the panel path of the origin that served the page, with the session value and no Authorization", async () => {
    const page = fakePage(() => Response.json({}, { status: 500 }));
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    await stateAfter(page, readStatus);
    const [request] = page.sent;
    expect(request?.path).toBe(NODE_API_PANEL_OPERATION_PATH);
    expect(request?.method).toBe("POST");
    expect(request?.headers.get(NODE_API_PANEL_SESSION_HEADER)).toBe("one");
    expect(request?.headers.has("authorization")).toBe(false);
  });

  it("keeps the session and shows reconnecting after one 401, then signs out and says the sign-in expired once the Node refuses it again and again", async () => {
    const page = fakePage(refused);
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const connection = makeConnection(page.platform, quickRecheck);
    const kinds = kindsUntil(connection, ({ kind }) => kind === "authExpired");
    await Effect.runPromise(readStatus(connection));
    expect(page.values.get(PANEL_SESSION_STORAGE_KEY)).toBe("one");
    expect(await kinds).toEqual([
      "reconnecting 1",
      "reconnecting 2",
      "reconnecting 3",
      "authExpired",
    ]);
    await Effect.runPromise(Effect.yieldNow);
    expect(connection.status.current()).toBe("signed-out");
    expect(page.values.has(PANEL_SESSION_STORAGE_KEY)).toBe(false);
  });

  it("keeps the sign-in while the Node does not answer after a 401, as during a restart, and shows connected once the check stops", async () => {
    let answers = 0;
    const page = fakePage((sent) => {
      answers += 1;
      return answers === 1 ? refused(sent) : Response.json({}, { status: 500 });
    });
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const connection = makeConnection(page.platform, quickRecheck);
    const kinds = kindsUntil(connection, ({ kind }) => kind === "connected");
    await Effect.runPromise(readStatus(connection));
    expect(await kinds).toEqual([
      ...[1, 2, 3, 4, 5, 6, 7].map(
        (attempt) => `reconnecting ${String(attempt)}`,
      ),
      "connected",
    ]);
    expect(connection.status.current()).not.toBe("signed-out");
    expect(page.values.get(PANEL_SESSION_STORAGE_KEY)).toBe("one");
  });

  it("ends the wait between two checks at Retry now", async () => {
    let answers = 0;
    const page = fakePage((sent) => {
      answers += 1;
      return answers === 1 ? refused(sent) : Response.json({}, { status: 500 });
    });
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const connection = makeConnection(page.platform, (check, wait) =>
      recheckSession(check, wait, "1 hour"),
    );
    const waiting = kindsUntil(connection, ({ kind }) => kind !== "connected");
    await Effect.runPromise(readStatus(connection));
    expect(await waiting).toEqual(["reconnecting 1"]);
    const next = kindsUntil(
      connection,
      (state) => state.kind === "reconnecting" && state.attempt === 2,
    );
    await Effect.runPromise(connection.retryNow);
    expect(await next).toEqual(["reconnecting 2"]);
  });

  it("removes the #code= fragment from the address before the first request, then redeems the code once", async () => {
    const page = fakePage(grant, "#code=abc");
    expect(await stateAfter(page, ({ start }) => start)).toBe("signed-in");
    expect(page.events).toStrictEqual([
      "address /",
      `request POST ${NODE_API_PANEL_SESSION_PATH}`,
    ]);
    expect(page.sent[0]?.body).toBe('{"code":"abc"}');
    expect(page.values.get(PANEL_SESSION_STORAGE_KEY)).toBe("granted");
  });

  it("redeems the code a person pasted, whether a link or the bare code", async () => {
    const link = fakePage(grant);
    const state = await stateAfter(link, (connection) =>
      connection.signInWithPaste("https://127.0.0.1:8443/panel/#code=pasted"),
    );
    expect(state).toBe("signed-in");
    expect(link.sent[0]?.body).toBe('{"code":"pasted"}');
    const bare = fakePage(grant);
    await stateAfter(bare, (connection) =>
      connection.signInWithPaste("  bare "),
    );
    expect(bare.sent[0]?.body).toBe('{"code":"bare"}');
  });

  it("marks a refused code as refused and keeps no session", async () => {
    const page = fakePage(refused, "#code=old");
    expect(await stateAfter(page, ({ start }) => start)).toBe("refused");
    expect(page.values.size).toBe(0);
  });

  it("starts signed out with no code and no stored session, and signed in with a stored one", async () => {
    const fresh = fakePage(grant);
    expect(await stateAfter(fresh, ({ start }) => start)).toBe("signed-out");
    expect(fresh.sent).toHaveLength(0);
    const returning = fakePage(grant);
    returning.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    expect(await stateAfter(returning, ({ start }) => start)).toBe("signed-in");
  });

  it("ends the session at the Node on sign out and leaves the page signed out whatever the Node answers", async () => {
    const page = fakePage(() => Response.json({}, { status: 500 }));
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    expect(await stateAfter(page, ({ signOut }) => signOut)).toBe("signed-out");
    const [request] = page.sent;
    expect(request?.method).toBe("DELETE");
    expect(request?.path).toBe(NODE_API_PANEL_SESSION_PATH);
    expect(request?.headers.get(NODE_API_PANEL_SESSION_HEADER)).toBe("one");
    expect(page.values.size).toBe(0);
  });
});

/** One read of `node.status` through the read gate, whatever it answers. */
const readThroughGate = ({ reads }: ConnectionService) =>
  Effect.ignore(
    Effect.tryPromise(() => reads.status({ messageId: "request_web_read" })),
  );

/** The requests the page sent for `node.status`, with the session value each carried. */
const statusReads = (page: FakePage) =>
  page.sent
    .filter(({ body }) => body.includes('"node.status"'))
    .map(({ headers }) => headers.get(NODE_API_PANEL_SESSION_HEADER));

/** The operation a request body names: `payload.method`. */
const methodOfBody = (body: string): unknown =>
  Reflect.get(Reflect.get(JSON.parse(body), "payload"), "method");

/** A Node that grants a pasted code as `granted` and answers `node.status` with `status`. */
const nodeAnswering =
  (status: (sent: Sent) => Response) =>
  (sent: Sent): Response =>
    sent.path === NODE_API_PANEL_SESSION_PATH ? grant(sent) : status(sent);

describe("the held answers of the read gate", () => {
  it("are never served to the next sign-in: a pasted sign-in reads the Node again", async () => {
    const page = fakePage(nodeAnswering((sent) => succeeded(sent, {})));
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const connection = makeConnection(page.platform);
    await Effect.runPromise(connection.start);
    await Effect.runPromise(readThroughGate(connection));
    await Effect.runPromise(readThroughGate(connection));
    expect(statusReads(page)).toStrictEqual(["one"]);
    await Effect.runPromise(connection.signInWithPaste("bare"));
    await Effect.runPromise(readThroughGate(connection));
    expect(statusReads(page)).toStrictEqual(["one", "granted"]);
  });

  it("forget a held precondition refusal when the sign-in changes, not 60 s later", async () => {
    const page = fakePage(
      nodeAnswering((sent) =>
        failedWith(sent, {
          code: "configuration_invalid",
          message: "The Session has no worktree of its own.",
        }),
      ),
    );
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const connection = makeConnection(page.platform);
    await Effect.runPromise(connection.start);
    await Effect.runPromise(readThroughGate(connection));
    await Effect.runPromise(readThroughGate(connection));
    expect(statusReads(page)).toStrictEqual(["one"]);
    await Effect.runPromise(connection.signOut);
    await Effect.runPromise(connection.signInWithPaste("bare"));
    await Effect.runPromise(readThroughGate(connection));
    expect(statusReads(page)).toStrictEqual(["one", "granted"]);
  });

  it("are forgotten when a write fails, since a failed write may have landed", async () => {
    const page = fakePage((sent) =>
      sent.body.includes('"node.status"')
        ? succeeded(sent, {})
        : failedWith(sent, { code: "internal_error", message: "No answer." }),
    );
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const connection = makeConnection(page.platform);
    await Effect.runPromise(readThroughGate(connection));
    await Effect.runPromise(
      Effect.ignore(
        writeNode((client, { commandId, options }) =>
          client.stopSession(
            { commandId, expectedRevision: "1", sessionId: "session_one" },
            options,
          ),
        ).pipe(Effect.provideService(Connection, connection)),
      ),
    );
    await Effect.runPromise(readThroughGate(connection));
    expect(statusReads(page)).toStrictEqual(["one", "one"]);
  });
});

describe("a write the Node turns away at its request slots", () => {
  // D-398: a read may ask again on its own, a change never. It goes to the Node once,
  // past the read gate, even when the Node answers it (correlated) with an
  // admission refusal, as a connection limit, an integration authorization,
  // a probe limit or a Team Workspace bootstrap lock may.
  it("goes to the Node once and fails with the Node's answer, never through the read gate's retries", async () => {
    const page = fakePage((sent) =>
      failedWith(
        sent,
        {
          code: "saturated",
          message: "The Node API ordinary operation limit was reached.",
          saturation: "admission",
        },
        429,
      ),
    );
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const connection = makeConnection(page.platform);
    const exit = await Effect.runPromise(
      Effect.exit(
        writeNode((client, { commandId, options }) =>
          client.stopSession(
            { commandId, expectedRevision: "1", sessionId: "session_one" },
            options,
          ),
        ).pipe(Effect.provideService(Connection, connection)),
      ),
    );
    expect(exit._tag).toBe("Failure");
    expect(page.sent.map(({ body }) => methodOfBody(body))).toStrictEqual([
      "session.stop",
    ]);
  });
});

describe("the recheck after a 401", () => {
  it("ends only the session it checked: a sign-in pasted while it ran stays", async () => {
    const page = fakePage(nodeAnswering(refused));
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    const later = { paste: Effect.void };
    const connection = makeConnection(page.platform, () =>
      Effect.suspend(() => later.paste).pipe(Effect.as("ended" as const)),
    );
    later.paste = connection.signInWithPaste("bare");
    await Effect.runPromise(readStatus(connection));
    await Effect.runPromise(Effect.sleep("20 millis"));
    expect(connection.status.current()).toBe("signed-in");
    expect(connection.state.current()).toEqual({ kind: "connected" });
    expect(page.values.get(PANEL_SESSION_STORAGE_KEY)).toBe("granted");
  });
});
