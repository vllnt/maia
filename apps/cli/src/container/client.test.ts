import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  type CliNodeResult,
  makeCliNodeOperations,
} from "../local-node/client.js";

import { makeContainerClient } from "./client.js";

void test("container client validates all six inputs before discovery", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const discoveries: string[] = [];
      const client = makeContainerClient(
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
      const invalid = { commandId: "invalid command", name: "Personal" };
      const rename = {
        ...invalid,
        containerId: "container_01",
        expectedRevision: "1",
      };
      const confirmation = {
        inputDigest: `sha256:${"a".repeat(64)}`,
        proof: "p".repeat(43),
      };
      const operations = [
        () => client.listContainers({ limit: 101 }),
        () => client.showContainer({ containerId: "all", limit: 1 }),
        () => client.previewContainerCreate(invalid),
        () => client.previewContainerRename(rename),
        () => client.confirmContainerCreate({ ...invalid, ...confirmation }),
        () => client.confirmContainerRename({ ...rename, ...confirmation }),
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
