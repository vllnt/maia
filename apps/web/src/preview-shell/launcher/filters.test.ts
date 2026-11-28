import { describe, expect, it } from "vitest";

import { hasFilters, parseQuery, passes } from "./filters";
import { type LauncherItem, rankLauncher } from "./rank";

describe("the launcher's typed filters", () => {
  it("splits each filter word from the search words", () => {
    expect(parseQuery("s:needs-you  a:Review m:host21 p:pantry fix")).toEqual(
      {
        filters: {
          agent: "review",
          machine: "host21",
          project: "pantry",
          status: "needs-you",
        },
        text: "fix",
      },
    );
  });

  it("reads the start of a status, and the last word for a field wins", () => {
    expect(parseQuery("s:need").filters).toEqual({ status: "needs-you" });
    expect(parseQuery("s:failed s:done").filters).toEqual({ status: "done" });
  });

  it("keeps an unknown prefix, an empty value or an unknown status as search text", () => {
    expect(parseQuery("x:y s:nope a: http://host")).toEqual({
      filters: {},
      text: "x:y s:nope a: http://host",
    });
    expect(hasFilters(parseQuery("plain words"))).toBe(false);
  });

  it("passes a Session whose names hold each value, spaces read as dashes", () => {
    const facets = {
      agent: "Code Review",
      machine: "Build box",
      project: "Pantry",
      status: "failed",
    };
    expect(
      passes(facets, { agent: "code-rev", machine: "build", status: "failed" }),
    ).toBe(true);
    expect(passes(facets, { status: "needs-you" })).toBe(false);
    expect(passes({ status: "failed" }, { machine: "build" })).toBe(false);
  });
});

const session = (
  id: string,
  { project, status }: { readonly project: string; readonly status: string },
  title: string,
): LauncherItem => ({
  facets: { project, status },
  id: `session:${id}`,
  keywords: [],
  kind: "session",
  shortcut: [],
  target: { kind: "toggle-theme" },
  title,
});

const ITEMS: readonly LauncherItem[] = [
  {
    id: "action:new-session",
    keywords: [],
    kind: "action",
    shortcut: [],
    target: { kind: "pick-project" },
    title: "New Session",
  },
  session("a", { project: "Pantry", status: "needs-you" }, "Fix the login"),
  session("b", { project: "Pantry", status: "failed" }, "Fix the build"),
  session("c", { project: "Atlas", status: "needs-you" }, "Ship the docs"),
];

const idsOf = (query: string) =>
  rankLauncher(ITEMS, query, []).flatMap(({ items }) =>
    items.map(({ id }) => id),
  );

describe("ranking with typed filters", () => {
  it("lists only the Sessions a filter passes, never the actions", () => {
    expect(idsOf("s:needs-you")).toEqual(["session:a", "session:c"]);
  });

  it("searches the words left among the Sessions that pass", () => {
    expect(idsOf("p:pantry build")).toEqual(["session:b"]);
    expect(idsOf("s:needs-you p:pantry")).toEqual(["session:a"]);
  });

  it("searches everything as before without a filter", () => {
    expect(idsOf("fix")).toEqual(["session:a", "session:b"]);
  });
});
