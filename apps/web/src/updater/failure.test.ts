import { MaiaClientError } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { classifyFailure, isUnreachable } from "./failure";

const answer = (code: string, message: string) =>
  new MaiaClientError("remote_error", message, {
    remoteError: { code, message, retryable: false },
  });

describe("a failed read of the updater", () => {
  it.each([
    ["a transport error", new TypeError("Failed to fetch")],
    [
      "a transport failure",
      new MaiaClientError("transport_failure", "No answer."),
    ],
    [
      "a reply no Node sent",
      new MaiaClientError("invalid_response", "The reply is no envelope."),
    ],
    [
      "a deadline",
      new DOMException("The operation timed out.", "TimeoutError"),
    ],
    [
      "an error the SDK built itself",
      new MaiaClientError("remote_error", "Built here.", {
        remoteError: {
          code: "role_denied",
          message: "Built here.",
          retryable: false,
        },
        synthetic: true,
      }),
    ],
    ["a thrown string", "boom"],
  ])("is unreachable for %s", (_name, error) => {
    expect(classifyFailure(error)).toStrictEqual({ kind: "unreachable" });
  });

  it("is denied, in the Node's words, when the Node refuses the role", () => {
    expect(
      classifyFailure(
        answer("role_denied", "The reader role may not do this."),
      ),
    ).toStrictEqual({
      kind: "denied",
      text: "The reader role may not do this.",
    });
  });

  it("is refused, in the Node's words, for any other answer of the Node", () => {
    expect(
      classifyFailure(answer("storage_conflict", "The record is stale.")),
    ).toStrictEqual({ kind: "refused", text: "The record is stale." });
  });

  it("calls only a Node that did not answer unreachable", () => {
    expect(isUnreachable({ kind: "unreachable" })).toBe(true);
    expect(isUnreachable({ kind: "denied", text: "No." })).toBe(false);
    expect(isUnreachable({ kind: "refused", text: "No." })).toBe(false);
  });
});
