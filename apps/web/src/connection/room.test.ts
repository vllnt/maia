import { MaiaClientError } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { failedWith, fakePage, type Sent } from "../testing/fake-page";

import { Connection, makeConnection } from "./connection";
import { faultOf } from "./read";
import { noRoomOf, noRoomText } from "./room";
import { failureText, writeNode } from "./write";

/** The Node's sentence: it names the figures, and the page shows it unchanged. */
const SENTENCE = "Disk free 3% is below the 5% a new Session needs.";

const saturated = (fields: object = {}) => ({
  code: "saturated",
  message: SENTENCE,
  retryable: true,
  ...fields,
});

/** The Node refuses every request: its account is at its limit. */
const accountFull = (sent: Sent) =>
  failedWith(sent, saturated({ saturation: "account" }), 429);

const sdkError = (remote: ReturnType<typeof saturated>) =>
  new MaiaClientError("remote_error", "x", {
    remoteError: { ...remote, retryable: true },
  });

describe("a refusal for lack of room", () => {
  it("names an account at its limit", () => {
    const room = noRoomOf(saturated({ saturation: "account" }));
    expect(room).toEqual({ kind: "account" });
    expect(room === undefined ? "" : noRoomText(room)).toBe(
      "This account is at its Session limit or its vendor limit.",
    );
  });

  it.each([
    ["disk", "This machine is low on disk space."],
    ["memory", "This machine is low on memory."],
    ["cpu", "This machine is low on CPU."],
  ] as const)("names a machine low on %s", (resource, text) => {
    const room = noRoomOf(saturated({ resource, saturation: "host" }));
    expect(room).toEqual({ kind: "host", resource });
    expect(room === undefined ? "" : noRoomText(room)).toBe(text);
  });

  it("names the machine without a resource it does not know", () => {
    expect(
      noRoomOf(saturated({ resource: "gpu", saturation: "host" })),
    ).toEqual({ kind: "host" });
    expect(noRoomText({ kind: "host" })).toBe(
      "This machine is low on disk space, memory or CPU.",
    );
  });

  it("leaves the Node's request slots, a refusal with no kind, and every other code to their own handling", () => {
    expect(noRoomOf(saturated({ saturation: "admission" }))).toBeUndefined();
    expect(noRoomOf(saturated())).toBeUndefined();
    expect(noRoomOf(saturated({ saturation: "later" }))).toBeUndefined();
    expect(noRoomOf({ code: "storage_conflict" })).toBeUndefined();
    expect(noRoomOf()).toBeUndefined();
  });

  it("is a read's own fault, not a busy Node that refreshes", () => {
    expect(faultOf(sdkError(saturated({ saturation: "account" })))).toBe(
      "full",
    );
    expect(faultOf(sdkError(saturated({ saturation: "host" })))).toBe("full");
    expect(faultOf(sdkError(saturated({ saturation: "admission" })))).toBe(
      "busy",
    );
  });

  // Regression: a brief limit the Node names no kind for (as a transcript read meets) left a Session page without its transcript.
  it("reads a saturated answer with no kind as a busy Node, so the page asks again", () => {
    expect(faultOf(sdkError(saturated()))).toBe("busy");
    expect(failureText(sdkError(saturated()))).toBe(SENTENCE);
  });

  it("puts the plain words before the Node's sentence wherever a page says why a change failed", () => {
    expect(failureText(sdkError(saturated({ saturation: "account" })))).toBe(
      `This account is at its Session limit or its vendor limit. ${SENTENCE}`,
    );
  });

  it("fails a change with the plain words, then the Node's sentence, and the room it lacked", async () => {
    const failure = await Effect.runPromise(
      writeNode((client, { commandId, options }) =>
        client.stopSession(
          { commandId, expectedRevision: "1", sessionId: "session_one" },
          options,
        ),
      ).pipe(
        Effect.flip,
        Effect.provide(
          Layer.succeed(
            Connection,
            makeConnection(fakePage(accountFull).platform),
          ),
        ),
      ),
    );
    expect(failure).toEqual({
      code: "saturated",
      room: { kind: "account" },
      text: `This account is at its Session limit or its vendor limit. ${SENTENCE}`,
    });
  });
});
