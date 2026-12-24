import { it } from "@effect/vitest";
import {
  type Connection,
  type ConnectionUsage,
  EXECUTOR_IDS,
  MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH,
} from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { declareCapabilities } from "../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import {
  type ExecutorsReportServices,
  listExecutors,
  showExecutor,
} from "./executors.js";

const at = "2026-11-20T10:00:00.000Z";
const nil: null = JSON.parse("null");
const registrations = [EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex].map(
  (id) => ({ capabilities: declareCapabilities({ turnStart: true }), id }),
);

const reading = (percent: number, checkedAt = at): ConnectionUsage => ({
  checkedAt,
  windows: [
    {
      id: "five_hour",
      kind: "session",
      usedPercent: percent,
      windowMinutes: 300,
    },
  ],
});

const account = (
  connectionId: string,
  executor: Connection["executor"],
  usage?: ConnectionUsage,
): Connection => ({
  configRoot: {
    kind: "maia-managed",
    path: `/example/accounts/${connectionId}`,
  },
  connectionId,
  createdAt: at,
  executor,
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: connectionId.replace("connection_", "account-"),
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
  ...(usage === undefined ? {} : { usage }),
});

/** A Node whose accounts live in a map, and whose vendor probe is `probe`. */
const node = (
  accounts: readonly Connection[],
  probe?: (connection: Connection) => Effect.Effect<ConnectionUsage>,
) => {
  const stored = new Map(accounts.map((item) => [item.connectionId, item]));
  const probed: string[] = [];
  const services: ExecutorsReportServices = {
    executors: { registrations },
    listExecutorConnections: (executor) =>
      Effect.sync(() =>
        [...stored.values()].filter((item) => item.executor === executor),
      ),
    ...(probe === undefined
      ? {}
      : {
          refreshUsage: (connection) =>
            Effect.gen(function* () {
              probed.push(connection.connectionId);
              const usage = yield* probe(connection);
              stored.set(connection.connectionId, { ...connection, usage });
            }),
        }),
  };
  return { probed, services };
};

const usageOf = (
  result: Effect.Success<ReturnType<typeof listExecutors>>,
  executor: string,
) =>
  result.executors
    .find((entry) => entry.executor === executor)
    ?.connections.map(({ connection, login }) => [
      connection.connectionId,
      connection.usage?.windows[0]?.usedPercent,
      connection.usage?.checkedAt,
      login,
    ]);

const fresh = "2026-11-21T09:00:00.000Z";
const codexAccounts = [
  account("connection_a", EXECUTOR_IDS.codex),
  account("connection_b", EXECUTOR_IDS.codex, reading(10)),
];

describe("executors list refresh", () => {
  it.effect(
    "answers from the stored readings and probes nothing without it",
    () =>
      Effect.gen(function* () {
        const { probed, services } = node(codexAccounts, () =>
          Effect.succeed(reading(99, fresh)),
        );
        const listed = yield* listExecutors(services, {});
        expect(probed).toEqual([]);
        expect(usageOf(listed, EXECUTOR_IDS.codex)).toEqual([
          ["connection_a", undefined, undefined, "unknown"],
          ["connection_b", 10, at, "signed-in"],
        ]);
      }),
  );

  it.effect("reads every account once and reports what each read stored", () =>
    Effect.gen(function* () {
      const accounts = [
        ...codexAccounts,
        account("connection_c", EXECUTOR_IDS.claudeCode),
      ];
      const { probed, services } = node(accounts, (connection) =>
        Effect.succeed(
          connection.connectionId === "connection_b"
            ? {
                checkedAt: fresh,
                unavailable: { reason: "signed_out" as const },
                windows: [],
              }
            : reading(42, fresh),
        ),
      );
      const listed = yield* listExecutors(services, { refresh: true });
      expect([...probed].sort()).toEqual([
        "connection_a",
        "connection_b",
        "connection_c",
      ]);
      expect(usageOf(listed, EXECUTOR_IDS.codex)).toEqual([
        ["connection_a", 42, fresh, "signed-in"],
        ["connection_b", undefined, fresh, "signed-out"],
      ]);
      expect(usageOf(listed, EXECUTOR_IDS.claudeCode)).toEqual([
        ["connection_c", 42, fresh, "signed-in"],
      ]);
    }),
  );

  it.effect("reads four accounts at a time", () =>
    Effect.gen(function* () {
      const accounts = Array.from({ length: 6 }, (_, index) =>
        account(`connection_${String(index)}`, EXECUTOR_IDS.codex),
      );
      const running = { now: 0, peak: 0 };
      const { probed, services } = node(accounts, () =>
        Effect.gen(function* () {
          running.now += 1;
          running.peak = Math.max(running.peak, running.now);
          yield* Effect.sleep("1 second");
          running.now -= 1;
          return reading(1, fresh);
        }),
      );
      const fiber = yield* Effect.forkChild(
        listExecutors(services, { refresh: true }),
      );
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(fiber);
      expect(probed).toHaveLength(6);
      expect(running.peak).toBe(4);
    }),
  );

  it.effect(
    "ends the pass at the 12 second ask deadline and keeps the stored reading of an account that did not answer",
    () =>
      Effect.gen(function* () {
        const accounts = [
          account("connection_quick", EXECUTOR_IDS.codex),
          account("connection_silent", EXECUTOR_IDS.codex, reading(10)),
          account("connection_slow", EXECUTOR_IDS.codex),
        ];
        const { services } = node(accounts, (connection) =>
          connection.connectionId === "connection_silent"
            ? Effect.never
            : Effect.sleep(
                connection.connectionId === "connection_quick"
                  ? "1 second"
                  : "11 seconds",
              ).pipe(Effect.as(reading(42, fresh))),
        );
        const finished = { done: false };
        const fiber = yield* Effect.forkChild(
          listExecutors(services, { refresh: true }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                finished.done = true;
              }),
            ),
          ),
        );
        yield* TestClock.adjust("11999 millis");
        expect(finished.done).toBe(false);
        yield* TestClock.adjust("1 millis");
        const listed = yield* Fiber.join(fiber);
        expect(usageOf(listed, EXECUTOR_IDS.codex)).toEqual([
          ["connection_quick", 42, fresh, "signed-in"],
          ["connection_silent", 10, at, "signed-in"],
          ["connection_slow", 42, fresh, "signed-in"],
        ]);
      }),
  );

  it.effect("keeps the stored readings on a Node that launches no vendor", () =>
    Effect.gen(function* () {
      const { services } = node(codexAccounts);
      const listed = yield* listExecutors(services, { refresh: true });
      expect(usageOf(listed, EXECUTOR_IDS.codex)).toEqual([
        ["connection_a", undefined, undefined, "unknown"],
        ["connection_b", 10, at, "signed-in"],
      ]);
    }),
  );

  it.effect("fails when the reading cannot be stored", () =>
    Effect.gen(function* () {
      const { services } = node(codexAccounts);
      const failure = yield* listExecutors(
        {
          ...services,
          refreshUsage: () =>
            Effect.fail(
              makeNodeRuntimeError(
                "storage_failed",
                "The reading was not stored.",
              ),
            ),
        },
        { refresh: true },
      ).pipe(Effect.flip);
      expect(failure.code).toBe("storage_failed");
    }),
  );
});

describe("executors show refresh", () => {
  it.effect("reads only the accounts of the executor it shows", () =>
    Effect.gen(function* () {
      const accounts = [
        ...codexAccounts,
        account("connection_c", EXECUTOR_IDS.claudeCode),
      ];
      const { probed, services } = node(accounts, () =>
        Effect.succeed(reading(7, fresh)),
      );
      const shown = yield* showExecutor(services, {
        executor: EXECUTOR_IDS.codex,
        refresh: true,
      });
      expect([...probed].sort()).toEqual(["connection_a", "connection_b"]);
      expect(
        shown.executor.connections.map(({ connection }) => [
          connection.connectionId,
          connection.usage?.checkedAt,
        ]),
      ).toEqual([
        ["connection_a", fresh],
        ["connection_b", fresh],
      ]);
    }),
  );

  it.effect(
    "reports why an executor cannot run a Session, capped to the protocol's bound, and nothing for one that can",
    () =>
      Effect.gen(function* () {
        const { services } = node([]);
        const reasons: Readonly<Record<string, string>> = {
          [EXECUTOR_IDS.codex]: "x".repeat(600),
          [EXECUTOR_IDS.pi]: "No executable pi was found on the Node's PATH.",
        };
        const report = {
          ...services,
          executors: {
            registrations: [...registrations, { id: EXECUTOR_IDS.pi }].map(
              ({ id }) => ({
                capabilities: declareCapabilities({ turnStart: true }),
                id,
                unavailable: () => Effect.succeed(reasons[id]),
              }),
            ),
          },
        };
        const shown = yield* showExecutor(report, {
          executor: EXECUTOR_IDS.pi,
        });
        expect(shown.executor.unavailable).toEqual({
          reason: reasons[EXECUTOR_IDS.pi],
        });
        const listed = yield* listExecutors(report, {});
        expect(
          listed.executors.map(({ executor, unavailable }) => [
            executor,
            unavailable?.reason.length,
          ]),
        ).toEqual([
          [EXECUTOR_IDS.claudeCode, undefined],
          [EXECUTOR_IDS.codex, MAX_EXECUTOR_UNAVAILABLE_REASON_LENGTH],
          [EXECUTOR_IDS.pi, reasons[EXECUTOR_IDS.pi]?.length],
        ]);
        expect(listed.executors[0]).not.toHaveProperty("unavailable");
      }),
  );

  it.effect("reads nothing for an executor the registry does not hold", () =>
    Effect.gen(function* () {
      const { probed, services } = node(codexAccounts, () =>
        Effect.succeed(reading(7, fresh)),
      );
      const failure = yield* showExecutor(services, {
        executor: "unknown-executor",
        refresh: true,
      }).pipe(Effect.flip);
      expect(failure.code).toBe("resource_not_found");
      expect(probed).toEqual([]);
    }),
  );
});
