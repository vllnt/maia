import type { ChildProcess } from "node:child_process";
import { once } from "node:events";

import { Crypto, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../runtime/errors/index.js";
import type {
  ManagedOrdinaryProcess,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../runtime/process/resource/index.js";

import { KeychainFailure } from "./keychain.js";
import { makeKeychainRunner } from "./keychain-runner.js";

const DEADLINE_MILLISECONDS = 10_000;

/** A stand-in for `security -i`: `echo` answers once stdin closes, `hang` never answers. */
const FAKE_SECURITY = `
const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  if (process.argv[1] === "hang") {
    setInterval(() => undefined, 1000);
    return;
  }
  process.stdout.write("ok:" + Buffer.concat(chunks).length + "\\n");
});
`;

type Mode = "echo" | "hang";

/** Where the facade parks the runner until a test opens the `proceed` gate. */
type Barrier = "delivery" | "launch" | "none";

type Gates = {
  readonly delivered: Deferred.Deferred<true>;
  readonly launched: Deferred.Deferred<true>;
  readonly proceed: Deferred.Deferred<true>;
};

/**
 * The runner's manager: it spawns real children from a rewritten request,
 * signals each step, and parks the runner at the chosen barrier.
 */
const parked = (
  manager: ProcessResourceManagerService,
  gates: Gates,
  barrier: Barrier,
): ProcessResourceManagerService => {
  const hold = (at: Barrier) =>
    barrier === at ? Deferred.await(gates.proceed) : Effect.void;
  const withDelivery = (process_: ManagedOrdinaryProcess) => {
    const input = process_.standardInput;
    if (input === undefined) return process_;
    return {
      ...process_,
      standardInput: {
        ...input,
        write: (chunk: Uint8Array) =>
          input.write(chunk).pipe(
            Effect.tap(() => Deferred.succeed(gates.delivered, true)),
            Effect.tap(() => hold("delivery")),
          ),
      },
    } satisfies ManagedOrdinaryProcess;
  };
  return {
    ...manager,
    spawn: (request) =>
      manager.spawn(request).pipe(
        Effect.tap(() => Deferred.succeed(gates.launched, true)),
        Effect.tap(() => hold("launch")),
        Effect.map((process_) =>
          process_.control === "process" ? withDelivery(process_) : process_,
        ),
      ),
  };
};

/** The runner's manager with every process's stdout replaced by a stream that fails with the host's error code. */
const failingOutput = (
  manager: ProcessResourceManagerService,
  code: NodeRuntimeErrorCode,
): ProcessResourceManagerService => ({
  ...manager,
  spawn: (request) =>
    manager.spawn(request).pipe(
      Effect.map((process_) =>
        process_.control === "process"
          ? {
              ...process_,
              standardOutput: Stream.fail(
                makeNodeRuntimeError(code, "The host output stream failed."),
              ),
            }
          : process_,
      ),
    ),
});

const harness = (mode: Mode, barrier: Barrier) => {
  const requests: ProcessResourceLaunchRequest[] = [];
  const { manager, processes } = makeTestProcessResourceManager({
    admitRequest: (request) =>
      Effect.sync(() => {
        requests.push(request);
        return {
          ...request,
          arguments_: ["--eval", FAKE_SECURITY, mode],
          environment: {},
          executable: process.execPath,
        };
      }),
  });
  return Effect.gen(function* () {
    const gates = {
      delivered: yield* Deferred.make<true>(),
      launched: yield* Deferred.make<true>(),
      proceed: yield* Deferred.make<true>(),
    } satisfies Gates;
    return {
      gates,
      manager: parked(manager, gates, barrier),
      processes,
      requests,
    };
  });
};

/** A random source with every byte fixed, so a test can name the launch ahead. */
const fixedCrypto = Layer.succeed(
  Crypto.Crypto,
  Crypto.make({
    digest: () => Effect.die("This test hashes nothing."),
    randomBytes: (size) => new Uint8Array(size).fill(171),
  }),
);

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Crypto.Crypto>,
): Promise<TValue> =>
  Effect.runPromise(
    effect.pipe(Effect.provide(Layer.mergeAll(fixedCrypto, TestClock.layer()))),
  );

/** Resolves once every child has exited, with no wait when it already has. */
const exited = async (children: readonly ChildProcess[]): Promise<void> => {
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode === null && child.signalCode === null)
        await once(child, "exit");
    }),
  );
};

describe("the Keychain runner", () => {
  it("names each launch from the random source it is given", async () => {
    const reply = await run(
      Effect.gen(function* () {
        const { manager, requests } = yield* harness("echo", "none");
        const runner = yield* makeKeychainRunner(manager);
        return { reply: yield* runner("hello"), requests };
      }),
    );

    expect(reply.reply).toEqual({ exitCode: 0, stdout: "ok:5\n" });
    expect(reply.requests.map((request) => request.owner)).toEqual([
      {
        commandId: "secret_store_abababab-abab-4bab-abab-abababababab",
        kind: "secret-store",
      },
    ]);
  });

  it("fails with a timeout when the deadline passes on the clock, and ends the helper", async () => {
    const outcome = await run(
      Effect.gen(function* () {
        const { gates, manager, processes } = yield* harness("hang", "none");
        const runner = yield* makeKeychainRunner(manager);
        const fiber = yield* Effect.forkChild(Effect.flip(runner("add")));
        yield* Deferred.await(gates.delivered);
        const children = [...processes.values()];
        yield* TestClock.adjust(DEADLINE_MILLISECONDS);
        return { children, failure: yield* Fiber.join(fiber), processes };
      }),
    );

    expect(outcome.failure).toEqual(
      new KeychainFailure({ problem: "timeout" }),
    );
    expect(outcome.children).toHaveLength(1);
    expect(outcome.processes.size).toBe(0);
    await exited(outcome.children);
  });

  it("still answers when the clock stands one millisecond short of the deadline", async () => {
    const reply = await run(
      Effect.gen(function* () {
        const { gates, manager } = yield* harness("echo", "launch");
        const runner = yield* makeKeychainRunner(manager);
        const fiber = yield* Effect.forkChild(runner("add"));
        yield* Deferred.await(gates.launched);
        yield* TestClock.adjust(DEADLINE_MILLISECONDS - 1);
        yield* Deferred.succeed(gates.proceed, true);
        return yield* Fiber.join(fiber);
      }),
    );

    expect(reply).toEqual({ exitCode: 0, stdout: "ok:3\n" });
  });

  describe("when the host fails the output stream", () => {
    it.each([
      ["saturated", "output_limit"],
      ["transport_failed", "host_failed"],
    ] as const)(
      "reports %s as %s and ends the helper",
      async (code, problem) => {
        const outcome = await run(
          Effect.gen(function* () {
            const { gates, manager, processes } = yield* harness(
              "hang",
              "delivery",
            );
            const runner = yield* makeKeychainRunner(
              failingOutput(manager, code),
            );
            const fiber = yield* Effect.forkChild(Effect.flip(runner("add")));
            yield* Deferred.await(gates.delivered);
            const children = [...processes.values()];
            yield* Deferred.succeed(gates.proceed, true);
            return { children, failure: yield* Fiber.join(fiber), processes };
          }),
        );

        expect(outcome.failure).toEqual(new KeychainFailure({ problem }));
        expect(outcome.children).toHaveLength(1);
        expect(outcome.processes.size).toBe(0);
        await exited(outcome.children);
      },
    );
  });

  describe("when the caller is interrupted", () => {
    it.each([["launch"], ["delivery"]] as const)(
      "ends the helper after %s",
      async (barrier) => {
        const outcome = await run(
          Effect.gen(function* () {
            const { gates, manager, processes } = yield* harness(
              "echo",
              barrier,
            );
            const runner = yield* makeKeychainRunner(manager);
            const fiber = yield* Effect.forkChild(runner("add"));
            yield* Deferred.await(
              barrier === "launch" ? gates.launched : gates.delivered,
            );
            const children = [...processes.values()];
            yield* Fiber.interrupt(fiber);
            return { children, processes };
          }),
        );

        expect(outcome.children).toHaveLength(1);
        expect(outcome.processes.size).toBe(0);
        await exited(outcome.children);
      },
    );
  });
});
