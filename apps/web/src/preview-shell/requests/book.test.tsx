import { describe, expect, it } from "vitest";

import { peekOf, type RequestBook, requestLineOf } from "./book";

const ignore = () => {
  // These tests answer no request.
};

const book = (peeks: RequestBook["peeks"]): RequestBook => ({
  peeks,
  respond: ignore,
  watch: () => ignore,
});

describe("requestLineOf", () => {
  it("gives a question its text and numbered choices, in place of the status words", () => {
    expect(
      requestLineOf({
        id: "approval_one",
        kind: "question",
        options: [
          { id: "option_1", label: "Pin it" },
          { id: "option_2", label: "Leave it" },
        ],
        summary: "Pin the version?",
      }),
    ).toBe("Pin the version?\n1 Pin it · 2 Leave it");
  });

  it("gives an approval the first line of what the worker asks to do", () => {
    expect(
      requestLineOf({
        forSession: false,
        id: "approval_two",
        kind: "approval",
        summary: 'Bash on /repo\n{"command":"rm -rf dist"}',
      }),
    ).toBe("Approve: Bash on /repo");
  });
});

describe("peekOf", () => {
  it("reads a request the book has not read yet as loading", () => {
    expect(peekOf(book(new Map()), "approval_one")).toEqual({
      status: "loading",
    });
    expect(
      peekOf(
        book(new Map([["approval_one", { status: "sent" }]])),
        "approval_one",
      ),
    ).toEqual({ status: "sent" });
  });
});
