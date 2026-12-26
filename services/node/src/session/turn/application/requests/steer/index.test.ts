import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { listAggregateEvents } from "../../../../../events/index.js";
import {
  commitCommand,
  findPersistedCommand,
} from "../../../../../storage/journal/index.js";
import { makeSessionTestDatabase } from "../../../../../testing/database/index.js";
import { nativeSteerCommand } from "../../../storage/index.js";
import {
  confirm,
  confirmed,
  digest,
  makeNode,
  nativeNode,
  type Node,
  noDelivery,
  otherInput,
  preview,
} from "../testing/steer-node.js";
import {
  actorId,
  bound,
  createdAt,
  heldTurn,
  startedAt,
} from "../testing/steer-records.js";

import {
  STEER_PREVIEW_TTL_MS,
  steerDigest,
  steerProofBinding,
} from "./steer.js";

const LOGIN_REFUSED = "/login is refused: it changes login, which Maia owns.";
const COMPACT_REFUSED =
  "/compact is a command of the test-steer executor: run it as a Session command, not as a message.";

/** Text whose first word is a command the executor declares, as a harness reads it, and the refusal it gets. */
const commandSteers = [
  ["/login", LOGIN_REFUSED],
  ["/LOGIN now", LOGIN_REFUSED],
  ["  /Compact keep the plan", COMPACT_REFUSED],
  ["\uFEFF\u00A0/compact", COMPACT_REFUSED],
  ["\u200B/compact", COMPACT_REFUSED],
  ["\u2060/login\u200B", LOGIN_REFUSED],
] as const;

/** A confirmation sealed as a preview would seal it, for text no preview would pass. */
const sealedConfirmation = (node: Node, text: string, path: string) => {
  const parameters = { ...bound, input: { text, type: "text" as const } };
  const inputDigest = steerDigest(actorId, parameters, path);
  const validUntil = new Date(startedAt + STEER_PREVIEW_TTL_MS).toISOString();
  return {
    ...parameters,
    inputDigest,
    proof: node.services.database.previewProofs.seal(
      steerProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
};

describe("a steer that carries a declared command (D-327)", () => {
  it.effect.each(
    commandSteers.flatMap(([text, message]) =>
      [true, false].map((native) => [text, message, native] as const),
    ),
  )(
    "refuses %j at preview with its refusal, %s (native: %s)",
    ([text, message, native]) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode({ native });
        const refused = yield* Effect.flip(
          preview(node, { ...bound, input: { text, type: "text" } }),
        );
        expect(refused).toMatchObject({
          code: "session_command_refused",
          message,
        });
        noDelivery(node);
      }),
  );

  it.effect.each(commandSteers)(
    "refuses %j at a native confirmation, even under a sealed proof, and delivers nothing",
    ([text, message]) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const refused = yield* Effect.flip(
          confirm(node, sealedConfirmation(node, text, "native")),
        );
        expect(refused).toMatchObject({
          code: "session_command_refused",
          message,
        });
        noDelivery(node);
      }),
  );

  it.effect(
    "refuses a command at an interrupt-restart confirmation before it sends or interrupts",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* makeNode();
        const refused = yield* Effect.flip(
          confirm(
            node,
            sealedConfirmation(node, "/login", "interrupt-restart"),
          ),
        );
        expect(refused).toMatchObject({
          code: "session_command_refused",
          message: LOGIN_REFUSED,
        });
        noDelivery(node);
      }),
  );

  it.effect.each(["/path/to/file fix this", "/clear", "//compact"])(
    "keeps %j a steer: no table holds that word",
    (text) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const parameters = { ...bound, input: { text, type: "text" as const } };
        const minted = yield* preview(node, parameters);
        yield* confirmed(node, {
          ...parameters,
          inputDigest: minted.inputDigest,
          proof: minted.proof,
          validUntil: minted.validUntil,
        });
        expect(node.steers.map(({ message }) => message)).toEqual([text]);
      }),
  );
});

describe("the native steer receipt", () => {
  const command = nativeSteerCommand({
    actorId,
    commandId: bound.commandId,
    requestDigest: digest({}, actorId, "native"),
    sessionId: heldTurn.sessionId,
    turnId: bound.turnId,
  });

  it("commits one internal event per command ID and names no input text", () => {
    const database = makeSessionTestDatabase();
    const first = commitCommand(database, command, createdAt);
    const replay = commitCommand(database, command, createdAt);
    const events = listAggregateEvents(database, {
      afterAggregateSequence: "0",
      aggregateId: bound.commandId,
      aggregateType: "turn-steer",
      limit: 10,
    });

    expect(first).toMatchObject({
      aggregateRevision: "1",
      duplicate: false,
      method: "turn.steer.confirm",
      targetId: bound.turnId,
      targetType: "turn",
    });
    expect(replay).toMatchObject({
      duplicate: true,
      receiptId: first.receiptId,
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      commandId: bound.commandId,
      eventType: "turn.steered",
    });
    const payload = events[0]?.payloadJson ?? "";
    expect(JSON.parse(payload)).toEqual({
      inputDigest: command.requestDigest,
      sessionId: heldTurn.sessionId,
      turnId: bound.turnId,
    });
    expect(`${payload}${first.resultJson}`).not.toContain(bound.input.text);
  });

  it("refuses the same command ID with other input", () => {
    const database = makeSessionTestDatabase();
    commitCommand(database, command, createdAt);

    expect(findPersistedCommand(database, command)?.duplicate).toBe(true);
    expect(() =>
      findPersistedCommand(database, {
        ...command,
        requestDigest: digest({ input: otherInput }, actorId, "native"),
      }),
    ).toThrow("The command identifier was already used for different input.");
  });
});
