import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import {
  type CliNodeResult,
  makeCliNodeOperations,
} from "../local-node/index.js";
import { runWithCliServices } from "../testing/cli.js";

import { makeRoutineCliClient } from "./client.js";

void test("routine client validates all fourteen inputs before discovery", () =>
  runWithCliServices(
    Effect.gen(function* () {
      const discoveries: string[] = [];
      const client = makeRoutineCliClient(
        makeCliNodeOperations({
          connector: () =>
            Effect.gen(function* () {
              discoveries.push("unexpected");
              return yield* Effect.fail(new Error("Discovery must not run."));
            }),
          discoveryOptions: {},
        }),
      );
      const confirmation = {
        inputDigest: `sha256:${"a".repeat(64)}`,
        proof: "p".repeat(43),
      };
      const create = {
        commandId: "command_routine",
        name: "Quarter hour",
        schedule: { expression: "every quarter hour", timezone: "UTC" },
        template: {
          executor: "codex-cli" as const,
          projectId: "project_01",
          prompt: "Go.",
        },
      };
      const transition = {
        commandId: "command_pause",
        expectedRevision: "0",
        routineId: "routine_all",
      };
      const update = { ...transition, prompt: "Go again." };
      const move = { ...transition, projectId: "project_02" };
      const operations = [
        () => client.listRoutines({ limit: 101 }),
        () => client.showRoutine({ routineId: "routine_all" }),
        () => client.previewRoutineCreate(create),
        () => client.confirmRoutineCreate({ ...create, ...confirmation }),
        () => client.pauseRoutine(transition),
        () => client.resumeRoutine(transition),
        () => client.previewRoutineDisable(transition),
        () => client.confirmRoutineDisable({ ...transition, ...confirmation }),
        () => client.previewRoutineRun(transition),
        () => client.confirmRoutineRun({ ...transition, ...confirmation }),
        () => client.previewRoutineUpdate(update),
        () => client.confirmRoutineUpdate({ ...update, ...confirmation }),
        () => client.previewRoutineMove(move),
        () => client.confirmRoutineMove({ ...move, ...confirmation }),
      ];
      yield* Effect.forEach(operations, (operation) =>
        Effect.gen(function* () {
          const result: CliNodeResult<unknown> = yield* operation();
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
