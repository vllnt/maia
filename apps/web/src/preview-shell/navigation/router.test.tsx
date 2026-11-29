import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { connectPage } from "../../connection";
import { type FakePage, fakePage, type Sent } from "../../testing/fake-page";

import { carryingAddress, isShellHref, redirectOf, ShellLink } from "./router";

describe("the shell's links", () => {
  it("render a plain anchor to the in-app address, with its attributes", () => {
    const html = renderToStaticMarkup(
      <ShellLink aria-current="page" href="/preview/settings/node" title="Node">
        Node
      </ShellLink>,
    );
    expect(html).toContain('href="/preview/settings/node"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain(">Node</a>");
  });
});

const grant = (sent: Sent) =>
  sent.path.endsWith("/session") && sent.method === "POST"
    ? Response.json({ session: "granted" })
    : new Response("", { status: 204 });

/** The first sign-in state after `starting`. */
const settled = ({ connection }: ReturnType<typeof connectPage>) =>
  Effect.callback<string>((resume) => {
    const { current, subscribe } = connection.status;
    const tell = () => {
      if (current() !== "starting") resume(Effect.succeed(current()));
    };
    const unsubscribe = subscribe(tell);
    tell();
    return Effect.sync(unsubscribe);
  });

/** The page once `/` moved it to `/preview`, as the root page moves it. */
const movedToPreview = (page: FakePage["page"]): FakePage["page"] => {
  const address = new URL(
    carryingAddress("/preview", page.location),
    page.location.origin,
  );
  return {
    ...page,
    location: {
      ...page.location,
      hash: address.hash,
      pathname: address.pathname,
      search: address.search,
    },
  };
};

describe("the move from / to /preview", () => {
  it("keeps the address's query and fragment", () => {
    expect(
      carryingAddress("/preview", { hash: "#code=abc", search: "?from=cli" }),
    ).toBe("/preview?from=cli#code=abc");
  });

  it("loads /preview as a new page when the address holds a fragment, so no router move keeps the printed link's #code=", () => {
    expect(
      redirectOf("/preview", true, {
        hash: "#code=abc",
        search: "?from=cli",
      }),
    ).toEqual({ href: "/preview?from=cli#code=abc", kind: "load" });
  });

  it("moves inside the page when the address holds a query alone, or nothing", () => {
    expect(redirectOf("/preview", true, { hash: "", search: "?x=1" })).toEqual({
      href: "/preview?x=1",
      kind: "move",
    });
    expect(redirectOf("/preview", true, { hash: "", search: "" })).toEqual({
      href: "/preview",
      kind: "move",
    });
  });

  it("drops the query and fragment of a move that does not carry them", () => {
    expect(
      redirectOf("/preview/w/w1", false, { hash: "#code=abc", search: "?x=1" }),
    ).toEqual({ href: "/preview/w/w1", kind: "move" });
  });

  it("leaves the printed link's #code= for /preview to redeem, once", async () => {
    const page = fakePage(grant, "#code=abc");
    const connected = connectPage(movedToPreview(page.page), page.fetch);
    expect(await Effect.runPromise(settled(connected))).toBe("signed-in");
    expect(page.sent.filter(({ method }) => method === "POST")).toHaveLength(1);
    expect(page.events[0]).toBe("address /preview");
    await connected.runtime.dispose();
  });
});

describe("a move inside the shell", () => {
  it("keeps a fragment and a query whole: the History API takes the href as it is", () => {
    const from = "/preview/w/w1/p/p1/routines";
    expect(isShellHref("/preview/w/w1/p/p1#routines", from)).toBe(true);
    expect(isShellHref("/preview?from=cli#code=abc", "/")).toBe(true);
  });
});
