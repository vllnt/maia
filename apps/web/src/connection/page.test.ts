import { NODE_API_PANEL_SESSION_HEADER } from "@maiaos/protocol";
import {
  PANEL_SESSION_STORAGE_KEY,
  type SessionStorage,
} from "@maiaos/sdk/browser/effect";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import { fakePage, type Sent } from "../testing/fake-page";

import { connectPage } from "./page";
import { REMEMBER_KEY } from "./remember";

const grant = (sent: Sent) =>
  sent.path.endsWith("/session") && sent.method === "POST"
    ? Response.json({ session: "granted" })
    : new Response("", { status: 204 });

/** Resolves with the first sign-in state after `starting`. */
const settled = ({ connection }: ReturnType<typeof connectPage>) =>
  Effect.callback<string>((resume) => {
    const { current, subscribe } = connection.status;
    const unsubscribe = subscribe(() => {
      if (current() === "starting") return;
      unsubscribe();
      resume(Effect.succeed(current()));
    });
    if (current() !== "starting") {
      unsubscribe();
      resume(Effect.succeed(current()));
    }
    return Effect.sync(unsubscribe);
  });

/**
 * The origin's tabs as one in-memory channel: a message one tab posts
 * reaches every other tab synchronously, inside the post, never the
 * sender. The browser's `BroadcastChannel` delivers later, on a task.
 */
const tabsChannel = () => {
  const tabs: EventTarget[] = [];
  return class TabDouble extends EventTarget {
    constructor() {
      super();
      tabs.push(this);
    }

    postMessage(data: unknown) {
      tabs
        .filter((tab) => tab !== this)
        .forEach((tab) => {
          tab.dispatchEvent(new MessageEvent("message", { data }));
        });
    }
  };
};

/** A fetch that answers every request but the sign-out, which it never answers; `signOutSent` resolves when the sign-out goes out. */
const unansweredSignOut = (fetch: typeof globalThis.fetch) => {
  const { promise: signOutSent, resolve } = Promise.withResolvers<"sent">();
  const waiting: typeof globalThis.fetch = (input, init) => {
    if (init?.method !== "DELETE") return fetch(input, init);
    resolve("sent");
    return Effect.runPromise(Effect.never);
  };
  return { fetch: waiting, signOutSent };
};

/**
 * Two signed-in tabs of one origin over one in-memory channel, each with its
 * own session storage. The Node answers the first tab's sign-out with
 * `signOut`; the second tab's requests it grants.
 */
const twoTabs = async (
  signOut: "never" | Response = new Response("", { status: 503 }),
) => {
  const channel = tabsChannel();
  const answer = (sent: Sent) =>
    sent.method === "DELETE" && signOut !== "never" ? signOut : grant(sent);
  const here = fakePage(answer, "#code=abc");
  const there = fakePage(grant, "#code=def");
  const waiting = unansweredSignOut(here.fetch);
  const tab = connectPage(
    here.page,
    signOut === "never" ? waiting.fetch : here.fetch,
    channel,
  );
  const peer = connectPage(there.page, there.fetch, channel);
  expect(await Effect.runPromise(settled(tab))).toBe("signed-in");
  expect(await Effect.runPromise(settled(peer))).toBe("signed-in");
  const close = async () => {
    await tab.runtime.dispose();
    await peer.runtime.dispose();
  };
  return { close, here, peer, signOutSent: waiting.signOutSent, tab, there };
};

describe("the connection of a page", () => {
  it("is made once per page, so a component that mounts twice redeems the one-time code once", async () => {
    const page = fakePage(grant, "#code=abc");
    const first = connectPage(page.page, page.fetch);
    const second = connectPage(page.page, page.fetch);
    expect(second).toBe(first);
    expect(await Effect.runPromise(settled(first))).toBe("signed-in");
    expect(page.sent.filter(({ method }) => method === "POST")).toHaveLength(1);
    expect(page.values.get(PANEL_SESSION_STORAGE_KEY)).toBe("granted");
    await first.runtime.dispose();
  });

  it("starts signed out on a page with no code and no stored session", async () => {
    const page = fakePage(grant);
    const connected = connectPage(page.page, page.fetch);
    expect(await Effect.runPromise(settled(connected))).toBe("signed-out");
    expect(page.sent).toHaveLength(0);
    await connected.runtime.dispose();
  });

  it("stays signed in on a reload: the stored session serves, with no request and no code", async () => {
    const signedIn = fakePage(grant, "#code=abc");
    await Effect.runPromise(
      settled(connectPage(signedIn.page, signedIn.fetch)),
    );
    // A reload is a new page over the same storage, its address already clean.
    const reloaded = {
      ...signedIn.page,
      location: { ...signedIn.page.location, hash: "" },
    };
    const connected = connectPage(reloaded, signedIn.fetch);
    expect(await Effect.runPromise(settled(connected))).toBe("signed-in");
    expect(signedIn.sent).toHaveLength(1);
    expect(signedIn.values.get(PANEL_SESSION_STORAGE_KEY)).toBe("granted");
    await connected.runtime.dispose();
  });

  it("keeps the address clean: the fragment leaves it before any request", async () => {
    const page = fakePage(grant, "#code=abc");
    const connected = connectPage(page.page, page.fetch);
    await Effect.runPromise(settled(connected));
    expect(page.events[0]).toBe("address /");
    expect(connected.loopback).toBe(true);
    await connected.runtime.dispose();
  });

  it("marks loopback only when the browser origin sits on the Node's own loopback", async () => {
    const base = fakePage(grant);
    const remote = connectPage(
      {
        ...base.page,
        location: {
          ...base.page.location,
          origin: "https://198.51.100.10:8443",
        },
      },
      base.fetch,
    );
    expect(remote.loopback).toBeUndefined();
    await remote.runtime.dispose();
  });
});

describe("a sign-out the Node does not confirm", () => {
  it("signs this tab out and says the revocation is unconfirmed when the Node answers the sign-out with a 503", async () => {
    const { close, here, tab } = await twoTabs();
    const outcome = await tab.runtime.runPromise(tab.connection.signOut);
    expect(outcome).toBe("unconfirmed");
    expect(tab.connection.unconfirmedSignOut.current()).toBe(true);
    expect(tab.connection.status.current()).toBe("signed-out");
    expect(here.values.get(PANEL_SESSION_STORAGE_KEY)).toBeUndefined();
    await close();
  });

  it("signs the origin's other tabs out too, and they clear their stored session", async () => {
    const { close, peer, tab, there } = await twoTabs();
    await tab.runtime.runPromise(tab.connection.signOut);
    expect(peer.connection.status.current()).toBe("signed-out");
    expect(there.values.get(PANEL_SESSION_STORAGE_KEY)).toBeUndefined();
    await close();
  });

  it("signs the other tabs out before the Node answers, so a tab closed while it waits still reaches them", async () => {
    const { close, peer, signOutSent, tab, there } = await twoTabs("never");
    tab.runtime.runFork(tab.connection.signOut);
    await signOutSent;
    expect(peer.connection.status.current()).toBe("signed-out");
    expect(there.values.get(PANEL_SESSION_STORAGE_KEY)).toBeUndefined();
    await close();
  });

  it("clears the unconfirmed notice at the tab's next sign-in", async () => {
    const { close, tab } = await twoTabs();
    await tab.runtime.runPromise(tab.connection.signOut);
    expect(tab.connection.unconfirmedSignOut.current()).toBe(true);
    await tab.runtime.runPromise(tab.connection.signInWithPaste("ghi"));
    expect(tab.connection.status.current()).toBe("signed-in");
    expect(tab.connection.unconfirmedSignOut.current()).toBe(false);
    await close();
  });
});

describe("a sign-out the Node confirms", () => {
  it("signs the origin's other tabs out too, with no notice in this tab", async () => {
    const { close, peer, tab, there } = await twoTabs(
      new Response(undefined, { status: 204 }),
    );
    expect(await tab.runtime.runPromise(tab.connection.signOut)).toBe(
      "confirmed",
    );
    expect(tab.connection.unconfirmedSignOut.current()).toBe(false);
    expect(peer.connection.status.current()).toBe("signed-out");
    expect(there.values.get(PANEL_SESSION_STORAGE_KEY)).toBeUndefined();
    await close();
  });
});

/** The origin's local storage, one map every tab of the origin shares. */
const sharedLocal = (values: Map<string, string>): SessionStorage => ({
  getItem: (key) => Option.getOrNull(Option.fromNullishOr(values.get(key))),
  removeItem: (key) => {
    values.delete(key);
  },
  setItem: (key, value) => {
    values.set(key, value);
  },
});

/**
 * Guards the sign-out's order: the page clears the stored value before the
 * other tabs hear of it. It reproduces no bug of the current order; the order where
 * they hear first fails it, since their clear of the shared value leaves the
 * revocation no session to send.
 */
describe("a sign-out of a sign-in this device remembers", () => {
  it("sends the Node the session value, though the other tabs share it and sign out first", async () => {
    const local = new Map([
      [PANEL_SESSION_STORAGE_KEY, "remembered"],
      [REMEMBER_KEY, "true"],
    ]);
    const channel = tabsChannel();
    const here = fakePage(() => new Response(undefined, { status: 204 }));
    const there = fakePage(grant);
    const tab = connectPage(
      { ...here.page, localStorage: sharedLocal(local) },
      here.fetch,
      channel,
    );
    const peer = connectPage(
      { ...there.page, localStorage: sharedLocal(local) },
      there.fetch,
      channel,
    );
    expect(await Effect.runPromise(settled(tab))).toBe("signed-in");
    expect(await Effect.runPromise(settled(peer))).toBe("signed-in");
    expect(await tab.runtime.runPromise(tab.connection.signOut)).toBe(
      "confirmed",
    );
    const revoke = here.sent.find(({ method }) => method === "DELETE");
    expect(revoke?.headers.get(NODE_API_PANEL_SESSION_HEADER)).toBe(
      "remembered",
    );
    expect(peer.connection.status.current()).toBe("signed-out");
    expect(local.has(PANEL_SESSION_STORAGE_KEY)).toBe(false);
    await tab.runtime.dispose();
    await peer.runtime.dispose();
  });
});
