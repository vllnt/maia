import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  type CliNodeResult,
  makeCliNodeOperations,
} from "../local-node/client.js";

import { makeHoldClient } from "./client.js";

void test("hold client validates all five inputs before discovery", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const discoveries: string[] = [];
      const client = makeHoldClient(
        makeCliNodeOperations({
          connector: () =>
            Effect.runPromise(
              Effect.gen(function* () {
                discoveries.push("unexpected");
                return yield* Effect.fail(new Error("Discovery must not run."));
              }),
            ),
          discoveryOptions: {},
        }),
      );
      const confirmation = {
        inputDigest: `sha256:${"a".repeat(64)}`,
        proof: "p".repeat(43),
      };
      const place = {
        commandId: "command_hold",
        reason: "Leak",
        running: "stop" as const,
        targets: [],
      };
      const release = {
        commandId: "command_release",
        expectedRevision: "1",
        holdId: "hold_all",
      };
      const operations = [
        () => client.listHolds({ limit: 101 }),
        () => client.previewHoldPlace(place),
        () => client.confirmHoldPlace({ ...place, ...confirmation }),
        () => client.previewHoldRelease(release),
        () => client.confirmHoldRelease({ ...release, ...confirmation }),
      ];
      yield* Effect.forEach(operations, (operation) =>
        Effect.gen(function* () {
          const result =
            yield* Effect.promise<CliNodeResult<unknown>>(operation);
          assert.equal(result.ok, false);
          if (result.ok) throw new Error("Invalid request succeeded.");
          assert.equal(result.error.code, "invalid_argument");
          assert.equal(
            JSON.stringify(result).includes(confirmation.proof),
            false,
          );
        }),
      );
      assert.deepEqual(discoveries, []);
    }),
  ));
