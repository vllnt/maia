import { describe, expect, it } from "vitest";

import {
  checkLineOf,
  checkSummaryOf,
  mergeBlockerOf,
  overallOf,
} from "./summary";

import type { CheckRow, CheckStatus, PullRequestView } from "..";

const checks = (...statuses: readonly CheckStatus[]): readonly CheckRow[] =>
  statuses.map((status, index) => ({
    id: String(index),
    name: `check ${String(index)}`,
    status,
  }));

describe("checkSummaryOf", () => {
  it("counts checks by status", () => {
    expect(
      checkSummaryOf(
        checks("passed", "failed", "passed", "pending", "running", "skipped"),
      ),
    ).toEqual({ failed: 1, passed: 2, pending: 1, running: 1, skipped: 1 });
  });
});

describe("checkLineOf", () => {
  it("names failures first and leaves skipped checks out", () => {
    expect(
      checkLineOf(
        checkSummaryOf(
          checks("passed", "failed", "pending", "running", "skipped"),
        ),
      ),
    ).toBe("1 failing, 1 running, 1 pending, 1 passed");
  });

  it("says when there is nothing to report", () => {
    expect(checkLineOf(checkSummaryOf(checks("skipped")))).toBe("No checks");
  });
});

describe("overallOf", () => {
  it.each([
    [["passed", "failed", "pending"], "failed"],
    [["passed", "pending"], "pending"],
    [["passed", "pending", "running"], "running"],
    [["passed", "skipped"], "passed"],
    [["skipped"], "skipped"],
    [[], "skipped"],
  ] as const)("reads %j as %s", (statuses, overall) => {
    expect(overallOf(checkSummaryOf(checks(...statuses)))).toBe(overall);
  });
});

describe("mergeBlockerOf", () => {
  const pr = (extra: Partial<PullRequestView>): PullRequestView => ({
    base: "main",
    branch: "fix",
    checks: checks("passed"),
    headSha: "a".repeat(40),
    mergeable: "mergeable",
    number: 1,
    repository: "example/app",
    reviews: [],
    state: "open",
    title: "Fix",
    url: "https://example.invalid/pr/1",
    ...extra,
  });

  it.each([
    [
      "a merged pull request",
      { state: "merged" },
      "The pull request is merged.",
    ],
    ["conflicts", { mergeable: "conflicting" }, "Resolve the conflicts first."],
    [
      "failing checks",
      { checks: checks("failed", "failed") },
      "2 failing checks.",
    ],
    [
      "unfinished checks",
      { checks: checks("pending") },
      "1 check not finished.",
    ],
    [
      "running checks",
      { checks: checks("running", "pending") },
      "2 checks not finished.",
    ],
    [
      "a change request",
      { reviews: [{ author: "a", id: "r", state: "changes-requested" }] },
      "A reviewer asked for changes.",
    ],
  ] as const)("names %s first", (_, extra, reason) => {
    expect(mergeBlockerOf(pr(extra))).toBe(reason);
  });

  it("says the merge operation is missing once nothing else blocks", () => {
    expect(mergeBlockerOf(pr({}))).toBe(
      "Merging from Maia needs a Node operation that does not exist yet.",
    );
  });
});
