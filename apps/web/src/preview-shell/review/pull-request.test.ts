import { describe, expect, it } from "vitest";

import { mergeTargetId, mergeTargetKey } from "./book";
import {
  badgeLabelOf,
  checksLineOf,
  checksToneOf,
  laneOf,
  leadOf,
  type PrBadge,
  pullRequestRefOf,
  selectedLinkOf,
  stateOf,
} from "./pull-request";

const OPEN: NonNullable<PrBadge["observation"]> = {
  checks: { failed: 0, passed: 4, pending: 0 },
  headSha: "a".repeat(40),
  mergeable: "mergeable",
  observedAt: "2026-11-26T10:00:00.000Z",
  state: "open",
};

const pr = (overrides: Partial<PrBadge> = {}): PrBadge => ({
  allowedAuthors: [],
  linkId: "link_one",
  number: 12,
  observation: OPEN,
  repository: "acme/shop",
  revision: "1",
  url: "https://example.test/acme/shop/pull/12",
  watching: false,
  ...overrides,
});

const observed = (
  state: "closed" | "merged" | "open",
  pending = 0,
): Pick<PrBadge, "observation"> => ({
  observation: {
    checks: { failed: 0, passed: 1, pending },
    headSha: "b".repeat(40),
    mergeable: "unknown",
    observedAt: "2026-11-26T10:00:00.000Z",
    state,
  },
});

describe("laneOf", () => {
  it("puts an open pull request with settled checks and no watch in Ready for review", () => {
    expect(laneOf([pr()])).toBe("ready");
  });

  it("puts an open pull request that is watched or still checking in Landing", () => {
    expect(laneOf([pr({ watching: true })])).toBe("landing");
    expect(laneOf([pr(observed("open", 2))])).toBe("landing");
  });

  it("gives no lane to merged, closed, unread or missing pull requests", () => {
    expect(laneOf([])).toBeUndefined();
    expect(laneOf([pr(observed("merged"))])).toBeUndefined();
    expect(laneOf([pr(observed("closed"))])).toBeUndefined();
    const { observation: _observation, ...unread } = pr();
    expect(laneOf([unread])).toBeUndefined();
  });

  it("reads the code host's summary of a pull request the Node never polled", () => {
    const { observation: _observation, ...unread } = pr();
    const summary = { draft: false, state: "open", title: "Fix" } as const;
    expect(laneOf([{ ...unread, summary }])).toBe("ready");
    const pending: PrBadge = {
      ...unread,
      summary: { ...summary, checks: "pending" },
    };
    expect(laneOf([pending])).toBe("landing");
    expect(stateOf(pending)).toBe("open");
    expect(checksToneOf(pending)).toBe("pending");
    expect(checksLineOf(pending)).toBeUndefined();
    const merged: PrBadge = {
      ...unread,
      summary: { ...summary, state: "merged" },
    };
    expect(laneOf([merged])).toBeUndefined();
    expect(badgeLabelOf(merged)).toBe("Pull request #12 in acme/shop, merged");
  });
});

describe("the badge", () => {
  it("leads with the open pull request, else the newest link", () => {
    const merged = pr({ linkId: "old", ...observed("merged") });
    expect(leadOf([merged, pr()])?.linkId).toBe("link_one");
    expect(
      leadOf([pr({ linkId: "a", ...observed("closed") }), merged])?.linkId,
    ).toBe("old");
  });

  it("reads the checks as passed of all, with the worst tone", () => {
    expect(checksLineOf(pr())).toBe("4/4");
    expect(checksToneOf(pr())).toBe("passed");
    const failing = pr({
      observation: { ...OPEN, checks: { failed: 1, passed: 2, pending: 1 } },
    });
    expect(checksLineOf(failing)).toBe("2/4");
    expect(checksToneOf(failing)).toBe("failed");
    const { observation: _observation, ...unread } = pr();
    expect(checksLineOf(unread)).toBeUndefined();
  });

  it("says the pull request in words", () => {
    expect(badgeLabelOf(pr({ watching: true }))).toBe(
      "Pull request #12 in acme/shop, open, 4 passed, 0 failing, 0 pending, watched",
    );
  });
});

describe("pullRequestRefOf", () => {
  it.each([
    ["acme/shop#12", { number: 12, repository: "acme/shop" }],
    ["  acme/shop/pull/7 ", { number: 7, repository: "acme/shop" }],
    [
      "https://code.example/acme/shop/pull/42",
      { number: 42, repository: "acme/shop" },
    ],
    [
      "https://code.example/acme/shop.js/pull/42/files?w=1",
      { number: 42, repository: "acme/shop.js" },
    ],
    [
      "https://code.example/acme/shop/pull/42#issuecomment-9",
      { number: 42, repository: "acme/shop" },
    ],
  ])("reads %j", (text, ref) => {
    expect(pullRequestRefOf(text)).toEqual(ref);
  });

  it.each([
    "",
    "12",
    "acme#12",
    "acme/shop",
    "acme/shop#0",
    "-acme/shop#3",
    "acme/../x#3",
    "acme/shop#99999999999",
  ])("refuses %j", (text) => {
    expect(pullRequestRefOf(text)).toBeUndefined();
  });
});

describe("selectedLinkOf and mergeTargetKey", () => {
  it("selects by linkId and falls back to leadOf when that link is unlinked", () => {
    const first = pr({ linkId: "link_a", number: 11 });
    const second = pr({ linkId: "link_b", number: 12 });
    expect(selectedLinkOf([first, second], "link_b")?.linkId).toBe("link_b");
    expect(selectedLinkOf([first], "link_b")?.linkId).toBe("link_a");
    expect(selectedLinkOf([], "link_b")).toBeUndefined();
  });

  it("changes the preview key when session, link, head revision or merge method changes", () => {
    const base = {
      headSha: "a".repeat(40),
      linkId: "link_12",
      method: "squash" as const,
      sessionId: "session_1",
    };
    expect(mergeTargetKey(base)).not.toBe(
      mergeTargetKey({ ...base, sessionId: "session_2" }),
    );
    expect(mergeTargetKey(base)).not.toBe(
      mergeTargetKey({ ...base, linkId: "link_13" }),
    );
    expect(mergeTargetKey(base)).not.toBe(
      mergeTargetKey({ ...base, headSha: "b".repeat(40) }),
    );
    expect(mergeTargetKey(base)).not.toBe(
      mergeTargetKey({ ...base, method: "rebase" }),
    );
    expect(
      mergeTargetId({
        number: 12,
        repository: "acme/shop",
        sessionId: "session_1",
      }),
    ).toBe("session_1:acme/shop#12");
  });
});
