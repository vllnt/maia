import { MaiaClientError } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { sdkFailure } from "../testing/command-fixtures.js";

import { type CommandFailure, failureOf } from "./failure.js";

const failureOfAnswer = (
  reply: Parameters<typeof sdkFailure>[0],
): Promise<CommandFailure> => sdkFailure(reply).catch(failureOf);

describe("the words of a failed command", () => {
  it.each([
    ["role_denied", "denied"],
    ["authorization_failed", "denied"],
    ["storage_conflict", "conflict"],
    ["revision_conflict", "conflict"],
    ["resource_not_found", "conflict"],
  ])("names a %s answer %s", async (code, reason) => {
    expect(await failureOfAnswer({ refusal: code })).toEqual({ reason });
  });

  it.each(["unsupported_method", "command_not_implemented"])(
    "names a %s answer unavailable and keeps its code, so a screen can tell a Node that lacks the method from one that has not built it",
    async (code) => {
      expect(await failureOfAnswer({ refusal: code })).toStrictEqual({
        code,
        reason: "unavailable",
      });
    },
  );

  it("names a Node that does not answer offline: the command may have run", async () => {
    expect(await failureOfAnswer({ silence: true })).toEqual({
      reason: "offline",
    });
  });

  it("names a refusal the Node marks retryable offline", async () => {
    expect(
      await failureOfAnswer({ refusal: "saturated", retryable: true }),
    ).toEqual({ reason: "offline" });
  });

  it("names a refusal of the input invalid, with its code and no text of the Node's", async () => {
    const failure = await failureOfAnswer({
      message: "The path /home/user/secret/repository is not a directory.",
      refusal: "path_invalid",
    });
    expect(failure).toStrictEqual({ code: "path_invalid", reason: "invalid" });
  });

  it.each([
    "path_invalid",
    "repository_invalid",
    "routine_event_unknown",
    "routine_interval_too_short",
    "routine_schedule_invalid",
  ])("names a %s refusal invalid", async (code) => {
    expect(await failureOfAnswer({ refusal: code })).toStrictEqual({
      code,
      reason: "invalid",
    });
  });

  it("names a request the SDK refuses to send invalid", () => {
    expect(
      failureOf(new MaiaClientError("invalid_request", "A field is missing.")),
    ).toStrictEqual({ code: "invalid_request", reason: "invalid" });
  });

  it.each([
    "configuration_invalid",
    "frame_invalid",
    "internal_error",
    "invalid_argument",
    "invalid_output",
    "protocol_invalid",
    "receipt_invalid",
    "step_failed",
    "storage_failed",
  ])("names a %s refusal unknown and keeps its code", async (code) => {
    expect(
      await failureOfAnswer({
        message: "A failure at /var/lib/maia/state.db.",
        refusal: code,
      }),
    ).toStrictEqual({ code, reason: "unknown" });
  });

  it("names a refusal of the protocol version unknown, with no message: the host's skew watch shows the reload notice", async () => {
    expect(
      await failureOfAnswer({
        message: "Protocol 9 is not served.",
        refusal: "protocol_incompatible",
      }),
    ).toStrictEqual({ code: "protocol_incompatible", reason: "unknown" });
  });

  it("names a failure the SDK did not raise unknown", () => {
    expect(failureOf(new TypeError("A defect."))).toStrictEqual({
      reason: "unknown",
    });
    expect(failureOf("not an error")).toStrictEqual({ reason: "unknown" });
  });
});
