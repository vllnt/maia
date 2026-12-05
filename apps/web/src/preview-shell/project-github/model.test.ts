import { describe, expect, it } from "vitest";

import {
  agoText,
  appendPage,
  DEFAULT_QUERY,
  type GithubList,
  queryKeyOf,
  refreshErrorText,
} from "./model";

const NOW = Date.parse("2026-12-04T09:10:00.000Z");
const ago = (seconds: number) =>
  agoText(new Date(NOW - seconds * 1000).toISOString(), NOW);

describe("agoText", () => {
  it("counts seconds under a minute", () => {
    expect(ago(12)).toBe("12 s ago");
    expect(ago(59)).toBe("59 s ago");
  });

  it("says just now before the first second, and for a clock that runs ahead of the Node", () => {
    expect(ago(0)).toBe("just now");
    expect(ago(-5)).toBe("just now");
  });

  it("moves up to minutes, hours and days", () => {
    expect(ago(60)).toBe("1 min ago");
    expect(ago(59 * 60 + 59)).toBe("59 min ago");
    expect(ago(60 * 60)).toBe("1 h ago");
    expect(ago(23 * 3600)).toBe("23 h ago");
    expect(ago(25 * 3600)).toBe("1 d ago");
  });

  it("says nothing for an instant it cannot read", () => {
    expect(agoText("not a time", NOW)).toBeUndefined();
  });
});

describe("queryKeyOf", () => {
  it("opens on the open pull requests of everyone", () => {
    expect(DEFAULT_QUERY).toEqual({
      draft: "any",
      kind: "pull-requests",
      mine: false,
      state: "open",
    });
  });

  it("tells one list from another, and ignores the draft choice for issues", () => {
    const keys = new Set([
      queryKeyOf(DEFAULT_QUERY),
      queryKeyOf({ ...DEFAULT_QUERY, state: "closed" }),
      queryKeyOf({ ...DEFAULT_QUERY, mine: true }),
      queryKeyOf({ ...DEFAULT_QUERY, draft: "draft" }),
      queryKeyOf({ ...DEFAULT_QUERY, kind: "issues" }),
    ]);
    expect(keys.size).toBe(5);
    expect(
      queryKeyOf({ ...DEFAULT_QUERY, draft: "ready", kind: "issues" }),
    ).toBe(queryKeyOf({ ...DEFAULT_QUERY, draft: "draft", kind: "issues" }));
  });
});

describe("refreshErrorText", () => {
  it("names why the list on screen is an older one", () => {
    expect(refreshErrorText("rate_limited")).toMatch(/rate limit/iu);
    expect(refreshErrorText("unavailable")).toMatch(/did not answer/iu);
  });
});

const CONNECTED = {
  host: "github.com",
  permission: "write",
  repository: "example/app",
  state: "connected",
  viewer: "octo-cat",
} as const;

const item = (number: number) =>
  ({
    assignees: [],
    comments: 0,
    labels: [],
    number,
    state: "open",
    title: `Issue ${String(number)}`,
    updatedAt: "2026-12-04T09:00:00.000Z",
    url: `https://github.com/example/app/issues/${String(number)}`,
  }) as const;

const page = (numbers: readonly number[], nextCursor?: string): GithubList => ({
  access: CONNECTED,
  items: numbers.map(item),
  ...(nextCursor === undefined ? {} : { nextCursor }),
  observedAt: "2026-12-04T09:00:00.000Z",
  refreshing: false,
});

describe("appendPage", () => {
  it("puts the next page after the held one and takes its cursor", () => {
    const merged = appendPage(page([5, 4], "c1"), page([3, 2], "c2"));
    expect(merged.items.map(({ number }) => number)).toEqual([5, 4, 3, 2]);
    expect(merged.nextCursor).toBe("c2");
  });

  it("ends the list when the last page names no cursor", () => {
    expect(appendPage(page([5], "c1"), page([4])).nextCursor).toBeUndefined();
  });

  it("lists an item once when the list moved between two reads and a page repeats it", () => {
    const merged = appendPage(page([5, 4], "c1"), page([4, 3]));
    expect(merged.items.map(({ number }) => number)).toEqual([5, 4, 3]);
  });

  it("keeps the first page's read time, which is the age of the list", () => {
    const held = { ...page([5], "c1"), observedAt: "2026-12-04T09:00:00.000Z" };
    const next = { ...page([4]), observedAt: "2026-12-04T09:05:00.000Z" };
    expect(appendPage(held, next).observedAt).toBe(held.observedAt);
  });
});
