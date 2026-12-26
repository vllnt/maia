import { expect, test, vi } from "vitest";

import {
  pinnedSourceRevision,
  resolveSourceRevision,
} from "./source-revision.mjs";

const pinned = "a".repeat(40);
const hosted = "b".repeat(40);
const head = "c".repeat(40);

test("prefers the release pin over the hosted SHA and the checkout", () => {
  const readHead = vi.fn(() => head);
  expect(
    resolveSourceRevision(
      { ["GITHUB_SHA"]: hosted, ["MAIA_SOURCE_REVISION"]: pinned },
      readHead,
    ),
  ).toBe(pinned);
  expect(readHead).not.toHaveBeenCalled();
});

test("falls back to the hosted SHA, then to the checkout", () => {
  const readHead = vi.fn(() => head);
  expect(resolveSourceRevision({ ["GITHUB_SHA"]: hosted }, readHead)).toBe(
    hosted,
  );
  expect(readHead).not.toHaveBeenCalled();
  expect(resolveSourceRevision({}, readHead)).toBe(head);
  expect(
    resolveSourceRevision(
      { ["GITHUB_SHA"]: "not-a-commit", ["MAIA_SOURCE_REVISION"]: "" },
      readHead,
    ),
  ).toBe(head);
});

test("accepts a SHA-256 object name", () => {
  expect(
    resolveSourceRevision({ ["MAIA_SOURCE_REVISION"]: "d".repeat(64) }, () => {
      throw new Error("The checkout is not read.");
    }),
  ).toBe("d".repeat(64));
});

test("treats an unset or empty pin as no pin", () => {
  expect(pinnedSourceRevision({})).toBeUndefined();
  expect(
    pinnedSourceRevision({ ["MAIA_SOURCE_REVISION"]: "" }),
  ).toBeUndefined();
});

test("fails on a pin that is not a full commit hash, whatever else is set", () => {
  ["main", "A".repeat(40), "a".repeat(39), `${pinned}\n`].forEach((pin) => {
    expect(() =>
      resolveSourceRevision(
        { ["GITHUB_SHA"]: hosted, ["MAIA_SOURCE_REVISION"]: pin },
        () => head,
      ),
    ).toThrow("MAIA_SOURCE_REVISION must be a full Git commit hash.");
  });
});

test("fails on a checkout revision that is not a commit hash", () => {
  expect(() => resolveSourceRevision({}, () => "HEAD")).toThrow(
    "The native process-host source revision is invalid.",
  );
});
