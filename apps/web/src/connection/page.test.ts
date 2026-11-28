import { PANEL_SESSION_STORAGE_KEY } from "@maiaos/sdk/browser/effect";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { fakePage, type Sent } from "../testing/fake-page";

import { connectPage } from "./page";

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
    await connected.runtime.dispose();
  });
});
