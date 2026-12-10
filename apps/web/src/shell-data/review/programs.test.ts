import { Effect, Layer, Ref } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  fakePage,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";

import { badgeOf, makeReadingSessions, readSessionReview } from "./programs";

const AT = "2026-12-01T10:00:00.000Z";

const WORKTREE = {
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/one",
  setup: "none",
  state: "active",
} as const;

/** What a coding Session carries: an executor and its worktree. */
const CODING = {
  executor: { connectionId: "connection_one", kind: "claude-code" },
  worktree: WORKTREE,
} as const;

const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));

/** A Node that shows one Session, with a worktree when `coding`, and answers every other read empty. */
const nodeOf =
  (coding: boolean) =>
  (sent: Sent): Response => {
    const method = methodOf(sent);
    if (method === "session.show")
      return succeeded(sent, {
        method,
        session: sessionRecord("session_one", coding ? CODING : {}),
      });
    if (method === "pr.status")
      return succeeded(sent, { method, statuses: [] });
    return succeeded(sent, { files: [], method, patch: "" });
  };

/** One review read against a fresh page, with what the page already knew of the Session. */
const readOnce = async (coding: boolean, known?: boolean) => {
  const page = fakePage(nodeOf(coding));
  const reading = makeReadingSessions();
  if (known !== undefined)
    await Effect.runPromise(
      Ref.set(reading, new Map([["session_one", known]])),
    );
  const review = await Effect.runPromise(
    readSessionReview("session_one", reading).pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const remembered = await Effect.runPromise(Ref.get(reading));
  return {
    known: remembered.get("session_one"),
    methods: page.sent.map((sent) => methodOf(sent)),
    review,
  };
};

describe("readSessionReview", () => {
  it("never asks for the diff or pull requests of a Session without a worktree, and remembers it has none", async () => {
    const { known, methods, review } = await readOnce(false);
    expect(methods).toEqual(["session.show"]);
    expect(review).toEqual({
      changes: { status: "none" },
      pullRequests: { status: "none" },
    });
    expect(known).toBe(false);
  });

  it("reads a Session's record first while the page does not know it has a worktree", async () => {
    const { known, methods } = await readOnce(true);
    expect(methods[0]).toBe("session.show");
    expect(methods.slice(1).toSorted()).toEqual(["pr.status", "session.diff"]);
    expect(known).toBe(true);
  });

  it("shows a link's code host read, its address, and why a read failed", () => {
    const link = {
      allowedAuthors: [],
      createdAt: AT,
      linkId: "prlink_one",
      number: 12,
      repository: "acme/shop",
      revision: "1",
      sessionId: "session_one",
      updatedAt: AT,
      watching: false,
    };
    const wakes = { delivered: 0, skipped: 0 };
    const summary = {
      checks: "failing",
      draft: false,
      observedAt: AT,
      review: "review_required",
      state: "open",
      title: "Fix the build",
      updatedAt: AT,
      url: "https://github.com/acme/shop/pull/12",
    } as const;
    expect(badgeOf({ link, summary, wakes })).toMatchObject({
      summary: {
        checks: "failing",
        draft: false,
        review: "review_required",
        state: "open",
        title: "Fix the build",
        updatedAt: AT,
      },
      url: summary.url,
    });
    const failed = badgeOf({ link, summaryError: "gh_signed_out", wakes });
    expect(failed.summary).toBeUndefined();
    expect(failed.summaryError).toMatch(/gh auth login/u);
    expect(failed.url).toBe("https://github.com/acme/shop/pull/12");
  });

  it("reads a known coding Session's record, diff and pull requests side by side", async () => {
    const { methods } = await readOnce(true, true);
    expect(methods.toSorted()).toEqual([
      "pr.status",
      "session.diff",
      "session.show",
    ]);
  });
});
