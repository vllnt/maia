import { Effect, Logger } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import { makeTurnSignalSink } from "./signal.js";

type Change = Parameters<
  NonNullable<Parameters<typeof makeTurnSignalSink>[0]["onSignal"]>
>[0];

/** A sink over a fake write, with the writes it received and the log lines it emitted. */
const open = async (failures = 0) => {
  const writes: Change[] = [];
  const logs: unknown[] = [];
  let remaining = failures;
  const logger = Logger.make(({ message }) => {
    logs.push(message);
  });
  const sink = await Effect.runPromise(
    makeTurnSignalSink({
      onSignal: (change) =>
        remaining-- > 0
          ? Effect.fail(makeNodeRuntimeError("storage_failed", "no write"))
          : Effect.sync(() => {
              writes.push(change);
            }),
    }).pipe(Effect.provide(Logger.layer([logger]))),
  );
  if (sink === undefined) throw new Error("No sink.");
  return { logs, sink, writes };
};

describe("the turn signal sink", () => {
  it("is absent for a runtime that records no signal", async () => {
    expect(await Effect.runPromise(makeTurnSignalSink({}))).toBeUndefined();
  });

  it("writes a change once per turn and skips a repeat of the last report", async () => {
    const { sink, writes } = await open();
    sink("turn_1", { set: "compacting" });
    sink("turn_1", { set: "compacting" });
    sink("turn_1", { clear: "compacting" });
    sink("turn_1", { clear: "compacting" });
    sink("turn_2", { set: "compacting" });
    await Promise.resolve();
    expect(writes).toEqual([
      { set: "compacting", turnId: "turn_1" },
      { clear: "compacting", turnId: "turn_1" },
      { set: "compacting", turnId: "turn_2" },
    ]);
  });

  it("keeps the order of a report that follows its opposite", async () => {
    const { sink, writes } = await open();
    sink("turn_1", { set: "compacting" });
    sink("turn_1", { clear: "compacting" });
    sink("turn_1", { set: "compacting" });
    await Promise.resolve();
    expect(writes.map((write) => ("set" in write ? "set" : "clear"))).toEqual([
      "set",
      "clear",
      "set",
    ]);
  });

  it("logs a failed write, never throws, and retries the same report next time", async () => {
    const { logs, sink, writes } = await open(1);
    expect(() => {
      sink("turn_1", { set: "rate_limited" });
    }).not.toThrow();
    await Promise.resolve();
    expect(writes).toEqual([]);
    expect(logs).toEqual([
      [
        "maia.node.turn_signal_unrecorded",
        new Map<string, unknown>([["code", "storage_failed"]]),
      ],
    ]);
    sink("turn_1", { set: "rate_limited" });
    await Promise.resolve();
    expect(writes).toEqual([{ set: "rate_limited", turnId: "turn_1" }]);
  });

  it("records every compaction, a repeat included, and none it cannot name", async () => {
    const compactions: unknown[] = [];
    const sink = await Effect.runPromise(
      makeTurnSignalSink({
        onCompacted: (input) =>
          Effect.sync(() => {
            compactions.push(input);
          }),
        onSignal: () => Effect.void,
      }),
    );
    if (sink === undefined) throw new Error("No sink.");
    const auto = {
      tokensAfter: 63_000,
      tokensBefore: 274_000,
      trigger: "auto",
    } as const;
    sink("turn_1", { clear: "compacting", compacted: auto });
    sink("turn_1", { clear: "compacting", compacted: auto });
    sink("turn_1", { clear: "compacting", compacted: true });
    sink("turn_1", { clear: "compacting" });
    await Promise.resolve();
    expect(compactions).toEqual([
      { ...auto, turnId: "turn_1" },
      { ...auto, turnId: "turn_1" },
    ]);
  });

  it("logs a compaction it could not record and keeps the signal", async () => {
    const logs: unknown[] = [];
    const writes: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logs.push(message);
    });
    const sink = await Effect.runPromise(
      makeTurnSignalSink({
        onCompacted: () =>
          Effect.fail(makeNodeRuntimeError("storage_failed", "no write")),
        onSignal: (change) =>
          Effect.sync(() => {
            writes.push(change);
          }),
      }).pipe(Effect.provide(Logger.layer([logger]))),
    );
    if (sink === undefined) throw new Error("No sink.");
    sink("turn_1", { clear: "compacting", compacted: { trigger: "manual" } });
    await Promise.resolve();
    expect(logs).toEqual([
      [
        "maia.node.turn_compaction_unrecorded",
        new Map<string, unknown>([["code", "storage_failed"]]),
      ],
    ]);
    expect(writes).toHaveLength(1);
  });

  it("logs an unreadable status name once, bounded in length", async () => {
    const { logs, sink } = await open();
    const name = `status:${"x".repeat(200)}`;
    sink("turn_1", { name, set: "unknown" });
    sink("turn_2", { name, set: "unknown" });
    await Promise.resolve();
    expect(logs).toEqual([
      ["maia.node.turn_signal_unknown", new Map([["name", name.slice(0, 64)]])],
    ]);
  });
});
