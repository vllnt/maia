import { MaiaClientError } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { failedWith, fakePage, type Sent } from "../testing/fake-page";

import { Connection, makeConnection } from "./connection";
import { failureText, writeNode } from "./write";

const over = (answer: (sent: Sent) => Response) =>
  Layer.succeed(Connection, makeConnection(fakePage(answer).platform));

const UNUSED = () => Response.json({}, { status: 500 });

describe("a command to the Node", () => {
  it("gives the call a command ID and a request ID, new for each command", async () => {
    const run = Effect.provide(
      writeNode((_client, call) =>
        Promise.resolve([call.commandId, call.options.messageId]),
      ),
      over(UNUSED),
    );
    const [first, second] = await Promise.all([
      Effect.runPromise(run),
      Effect.runPromise(run),
    ]);
    expect(first?.every((id) => id.length > 0)).toBe(true);
    expect(first?.[0]).not.toBe(second?.[0]);
  });

  it("fails with the Node's own text when it refuses the command", async () => {
    const failure = await Effect.runPromise(
      writeNode((client, { commandId, options }) =>
        client.stopSession(
          { commandId, expectedRevision: "1", sessionId: "session_one" },
          options,
        ),
      ).pipe(
        Effect.flip,
        Effect.provide(
          over((sent) =>
            failedWith(sent, {
              code: "storage_conflict",
              message: "The Session revision is stale.",
            }),
          ),
        ),
      ),
    );
    // The code stays beside the words, so a page can say it plainer.
    expect(failure).toEqual({
      code: "storage_conflict",
      text: "The Session revision is stale.",
    });
  });

  it("fails with the page's words when the Node gave none", async () => {
    const failure = await Effect.runPromise(
      writeNode(() => Promise.reject(new Error("offline"))).pipe(
        Effect.flip,
        Effect.provide(over(UNUSED)),
      ),
    );
    expect(failure.text).toBe(
      "The Node did not answer, so the change may have been made. Read the current state again.",
    );
    // The Node never answered: the write may have landed, so no page calls it "not sent".
    expect(failure.unanswered).toBe(true);
  });
});

describe("failureText", () => {
  it("prefers the Node's text", () => {
    expect(
      failureText(
        new MaiaClientError("remote_error", "x", {
          remoteError: {
            code: "storage_conflict",
            message: "The title is taken.",
            retryable: false,
          },
        }),
      ),
    ).toBe("The title is taken.");
  });

  it("words an error that carries no text of the Node", () => {
    expect(failureText(new MaiaClientError("cancelled", "stopped"))).toBe(
      "The request was cancelled.",
    );
  });
});
