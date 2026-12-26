import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../../../../runtime/errors/index.js";
import { nativeSteerCommand } from "../../../storage/index.js";
import {
  confirm,
  confirmation,
  confirmed,
  digest,
  nativeNode,
  noDelivery,
  otherInput,
  preview,
} from "../testing/steer-node.js";
import {
  actorId,
  alreadyUsed,
  bound,
  heldTurn,
  runtimeTurnId,
  startedAt,
} from "../testing/steer-records.js";

import { STEER_PREVIEW_TTL_MS } from "./steer.js";

describe("turn.steer on an executor that declares steer", () => {
  it.effect("names the native path in the preview and delivers nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);

      expect(minted).toMatchObject({
        ...bound,
        method: "turn.steer.preview",
        path: "native",
      });
      expect(minted.inputDigest).toBe(digest({}, actorId, "native"));
      expect(minted.inputDigest).not.toBe(digest());
      noDelivery(node);
    }),
  );

  it.effect(
    "hands the input to the running turn once and commits one receipt, with no new turn, interrupt or restart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);

        const result = yield* confirmed(node, confirmation(minted));

        expect(result).toMatchObject({
          delivery: "new",
          method: "turn.steer.confirm",
          path: "native",
          receipt: {
            actorId,
            commandId: bound.commandId,
            method: "turn.steer.confirm",
            receiptId: "receipt_native_01",
            target: { id: bound.turnId, type: "turn" },
          },
        });
        expect(result.turn).toEqual(heldTurn);
        expect(result.source).toEqual(heldTurn);
        expect(node.steers).toEqual([
          {
            commandId: bound.commandId,
            message: bound.input.text,
            runtimeTurnId,
            sessionId: heldTurn.sessionId,
          },
        ]);
        expect(node.commits).toEqual([
          nativeSteerCommand({
            actorId,
            commandId: bound.commandId,
            requestDigest: minted.inputDigest,
            sessionId: heldTurn.sessionId,
            turnId: bound.turnId,
          }),
        ]);
        expect(node.sends).toEqual([]);
        expect(node.interrupts).toEqual([]);
      }),
  );

  it.effect(
    "replays a retry under the same command ID: the same receipt, nothing delivered again, no proof needed",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);
        const first = yield* confirmed(node, confirmation(minted));

        yield* TestClock.adjust("1 hour");
        node.live.state = "interrupted";
        const retry = yield* confirmed(node, confirmation(minted));

        expect(first.delivery).toBe("new");
        expect(retry).toMatchObject({
          delivery: "duplicate",
          method: "turn.steer.confirm",
          path: "native",
          receipt: first.receipt,
        });
        expect(retry.turn.state).toBe("interrupted");
        expect(node.steers).toHaveLength(1);
        expect(node.commits).toHaveLength(1);
      }),
  );

  it.effect("refuses the same command ID with different input", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      yield* confirmed(node, confirmation(yield* preview(node)));

      const other = { ...bound, input: otherInput };
      const minted = yield* preview(node, other);
      const refused = yield* Effect.flip(
        confirm(node, {
          ...other,
          inputDigest: minted.inputDigest,
          proof: minted.proof,
          validUntil: minted.validUntil,
        }),
      );

      expect(refused).toBe(alreadyUsed);
      expect(node.steers).toHaveLength(1);
      expect(node.commits).toHaveLength(1);
    }),
  );

  it.effect("refuses a confirmation that no longer matches its preview", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);

      const refused = yield* Effect.flip(
        confirm(node, { ...confirmation(minted), input: otherInput }),
      );

      expect(refused).toMatchObject({
        message: "The steer confirmation no longer matches its preview.",
      });
      noDelivery(node);
    }),
  );

  it.effect("refuses an expired confirmation", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);

      yield* TestClock.adjust(STEER_PREVIEW_TTL_MS);
      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

      expect(refused).toMatchObject({
        message: "The steer confirmation has expired; preview the steer again.",
      });
      noDelivery(node);
    }),
  );

  it.effect("refuses a turn that stopped running since the preview", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);
      node.live.state = "interrupted";

      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The turn is interrupted, not running: send a turn to the Session instead of steering.",
      });
      noDelivery(node);
    }),
  );

  it.effect("refuses a Session that moved to another revision", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startedAt);
      const node = yield* nativeNode();
      const minted = yield* preview(node);
      node.live.revision = "5";

      const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The Session is at revision 5, not 4: read it again before steering.",
        retryable: true,
      });
      noDelivery(node);
    }),
  );

  it.effect(
    "refuses a turn its executor no longer holds, such as one left by a restart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode({ unheld: true });
        const minted = yield* preview(node);

        const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

        expect(refused).toMatchObject({
          code: "storage_conflict",
          message:
            "The turn is not live in its executor: send a turn to the Session instead of steering.",
        });
        noDelivery(node);
      }),
  );

  it.effect(
    "records no receipt when the executor fails the delivery, and a retry delivers",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);
        const failure = makeNodeRuntimeError(
          "outcome_unknown",
          "The executor could not take the input.",
        );
        node.live.steerFailure = failure;

        const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

        expect(refused).toBe(failure);
        expect(node.commits).toEqual([]);

        delete node.live.steerFailure;
        const retried = yield* confirmed(node, confirmation(minted));
        expect(retried.delivery).toBe("new");
        expect(node.commits).toHaveLength(1);
      }),
  );

  it.effect(
    "leaves a retry after a failed commit to the executor, which delivers nothing twice",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(startedAt);
        const node = yield* nativeNode();
        const minted = yield* preview(node);
        const failure = makeNodeRuntimeError(
          "storage_failed",
          "The Maia command could not be persisted.",
        );
        node.live.commitFailure = failure;

        const refused = yield* Effect.flip(confirm(node, confirmation(minted)));

        expect(refused).toBe(failure);
        expect(node.steers).toHaveLength(1);
        expect(node.commits).toEqual([]);

        delete node.live.commitFailure;
        const retried = yield* confirmed(node, confirmation(minted));

        // The retry reached the executor again, which held the ID and delivered nothing.
        expect(node.steers).toHaveLength(2);
        expect(retried.delivery).toBe("duplicate");
        expect(node.commits).toHaveLength(1);
      }),
  );
});
