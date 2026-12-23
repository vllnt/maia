import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { sendTurnRequest } from "../turn/application/index.js";

import { executeSessionCommandRequest } from "./requests.js";
import {
  bound,
  fail,
  makeNode,
  run,
  SESSION_ID,
} from "./testing/session-node.js";

const pickSealed = (preview: unknown) => {
  const { inputDigest, proof, validUntil } = preview as {
    readonly inputDigest: string;
    readonly proof: string;
    readonly validUntil: string;
  };
  return { inputDigest, proof, validUntil };
};

describe("session commands", () => {
  it("answers a confirmation retried past its offer's end with the turn it queued, and runs nothing again", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact"),
      }),
    );
    const confirmation = {
      method: "session.command.confirm" as const,
      parameters: { ...bound("compact"), ...pickSealed(preview) },
    };
    const first = await run(
      executeSessionCommandRequest(node.services, confirmation),
    );
    const retried = await run(
      Effect.gen(function* () {
        yield* TestClock.setTime(
          Date.parse(confirmation.parameters.validUntil) + 1,
        );
        return yield* executeSessionCommandRequest(node.services, confirmation);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(first).toMatchObject({ delivery: "new" });
    expect(retried).toMatchObject({
      class: "mutating",
      delivery: "duplicate",
      method: "session.command.confirm",
      receipt: {
        commandId: "command_compact",
        receiptId: "receipt_command",
      },
      turn: { id: "turn_command" },
    });
    expect(node.sent).toEqual(["/compact"]);
  });

  it("refuses a retry past the offer's end that changes the request or forges the proof, and runs nothing again", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact"),
      }),
    );
    const sealed = { ...bound("compact"), ...pickSealed(preview) };
    await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.confirm",
        parameters: sealed,
      }),
    );
    const pastEnd = Date.parse(sealed.validUntil) + 1;

    const failures = await Promise.all(
      [
        { ...sealed, arguments: "keep everything" },
        { ...sealed, proof: "A".repeat(43) },
      ].map((parameters) =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* TestClock.setTime(pastEnd);
            return yield* Effect.flip(
              executeSessionCommandRequest(node.services, {
                method: "session.command.confirm",
                parameters,
              }),
            );
          }).pipe(Effect.provide(TestClock.layer())),
        ),
      ),
    );

    expect(failures.map(({ code }) => code)).toEqual([
      "storage_conflict",
      "storage_conflict",
    ]);
    expect(node.sent).toEqual(["/compact"]);
  });

  it("refuses a confirmation for another request, a forged proof or an expired preview", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact"),
      }),
    );
    const sealed = { ...bound("compact"), ...pickSealed(preview) };
    const expiredAt = "2020-01-01T00:00:00.000Z";

    const failures = await Promise.all(
      [
        { ...sealed, arguments: "keep everything" },
        { ...sealed, proof: "A".repeat(43) },
        {
          ...sealed,
          proof: node.services.database.previewProofs.seal(
            `${sealed.inputDigest}\n${expiredAt}`,
          ),
          validUntil: expiredAt,
        },
      ].map((parameters) =>
        fail(
          executeSessionCommandRequest(node.services, {
            method: "session.command.confirm",
            parameters,
          }),
        ),
      ),
    );

    expect(failures.map(({ code, message }) => [code, message])).toEqual([
      [
        "storage_conflict",
        "The command confirmation no longer matches its preview.",
      ],
      [
        "storage_conflict",
        "The command confirmation no longer matches its preview.",
      ],
      [
        "storage_conflict",
        "The command confirmation has expired; preview the command again.",
      ],
    ]);
    expect(node.sent).toEqual([]);
  });

  it("refuses a declared command sent as a turn, and keeps other slash text a turn", async () => {
    const node = makeNode();
    const turn = (text: string) =>
      sendTurnRequest(node.services, {
        method: "turn.send",
        parameters: {
          commandId: `command_${text.length.toString()}`,
          expectedRevision: "4",
          input: { text, type: "text" },
          sessionId: SESSION_ID,
        },
      });

    const failures = await Promise.all(
      ["  /Compact now", "\u200B/compact", "\uFEFF/LOGIN", "/cd /etc"].map(
        (text) => fail(turn(text)),
      ),
    );
    await run(turn("/tmp is full"));
    await run(turn("/path/to/file fix this"));

    expect(failures.map(({ code, message }) => [code, message])).toEqual([
      [
        "session_command_refused",
        "/compact is a command of the test-commands executor: run it as a Session command, not as a message.",
      ],
      [
        "session_command_refused",
        "/compact is a command of the test-commands executor: run it as a Session command, not as a message.",
      ],
      [
        "session_command_refused",
        "/login is refused: it changes login, which Maia owns.",
      ],
      [
        "session_command_refused",
        "/cd is refused: it changes working directory, which Maia owns.",
      ],
    ]);
    expect(node.sent).toEqual(["/tmp is full", "/path/to/file fix this"]);
  });
});
