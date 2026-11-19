import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  declareCapabilities,
  makeExecutorRegistry,
} from "../harness/registry/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import { executeRoutineRequest } from "./application.js";
import { makeRoutineDatabaseOperations } from "./database-operations.js";

const at = "2026-10-03T10:00:00.000Z";

it.effect(
  "a routine preview naming an unregistered executor fails with the registry's error",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(at));
      const database = makeSessionTestDatabase();
      database
        .prepare(
          `INSERT INTO connections(connection_id, name, executor, config_root_kind,
             config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
           VALUES ('connection_gateway', 'gateway', 'codex-cli', 'maia-managed',
             '/private/gateway', 'enabled', 2, 1, ?, ?)`,
        )
        .run(at, at);
      database
        .prepare(
          "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES ('connection_gateway', 'https://gateway.example.com', ?)",
        )
        .run(at);
      const operations = makeRoutineDatabaseOperations(
        database,
        yield* Semaphore.make(1),
      );
      const executors = yield* makeExecutorRegistry([
        {
          capabilities: declareCapabilities({ turnStart: true }),
          id: "test-known",
          runtime: "runtime",
        },
      ]);
      const preview = (executor: string) =>
        executeRoutineRequest(operations, executors, {
          method: "routine.create.preview",
          parameters: {
            commandId: `command_routine_${executor}`,
            name: "Digest",
            schedule: { expression: "*/15 * * * *", timezone: "UTC" },
            template: {
              connectionId: "connection_gateway",
              executor,
              projectId: "project_01",
              prompt: "Go.",
            },
          },
        });
      expect(yield* Effect.flip(preview("test-missing"))).toMatchObject({
        code: "command_not_implemented",
        message: "The test-missing executor is not registered on this node.",
      });
      expect((yield* preview("test-known")).method).toBe(
        "routine.create.preview",
      );
    }),
);
