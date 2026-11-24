import {
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
} from "@maiaos/protocol";
import { PANEL_SESSION_STORAGE_KEY } from "@maiaos/sdk/browser/effect";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  type FakePage,
  fakePage,
  refused,
  type Sent,
} from "../testing/fake-page";

import { type ConnectionService, makeConnection } from "./connection";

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

  it("moves the page to signed out and forgets the session when the Node answers 401", async () => {
    const page = fakePage(refused);
    page.values.set(PANEL_SESSION_STORAGE_KEY, "one");
    expect(await stateAfter(page, readStatus)).toBe("signed-out");
    expect(page.values.has(PANEL_SESSION_STORAGE_KEY)).toBe(false);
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
