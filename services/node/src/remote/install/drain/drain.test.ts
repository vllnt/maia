import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { RemoteCommand } from "../../command/index.js";

import { drainNode, drainToIdle, NodeDrain, withIdleWait } from "./drain.js";
import { DEFAULT_DRAIN } from "./idle.js";
import {
  fakeNode,
  IDLE_WAIT,
  NO_COMMAND,
  SERVICE,
} from "./testing/fake-node.js";

describe("draining a Node before an update", () => {
  it.effect(
    "holds every Project, waits until nothing is busy, then releases",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [0, 2, 1, 0]);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "ab-12", DEFAULT_DRAIN),
        );
        yield* TestClock.adjust(DEFAULT_DRAIN.poll);
        yield* TestClock.adjust(DEFAULT_DRAIN.poll);
        yield* Fiber.join(drain);
        expect(node.calls).toEqual([
          "busy:0",
          "place:3",
          "busy:2",
          "busy:1",
          "busy:0",
          "release:hold_1",
        ]);
      }),
  );

  it.effect(
    "hands its idle wait to every drain inside withIdleWait and to none outside it",
    () =>
      Effect.gen(function* () {
        const waits = yield* Ref.make<readonly (number | undefined)[]>([]);
        const recorder: typeof drainNode = (_service, _nonce, idleWait) =>
          Ref.update(waits, (seen) => [
            ...seen,
            idleWait === undefined ? undefined : Duration.toMillis(idleWait),
          ]);
        const install = Effect.service(NodeDrain).pipe(
          Effect.flatMap((drain) => drain(SERVICE, "n")),
        );
        yield* install.pipe(
          withIdleWait(IDLE_WAIT),
          Effect.andThen(install),
          Effect.provideService(NodeDrain, recorder),
          Effect.provide(NO_COMMAND),
        );
        expect(yield* Ref.get(waits)).toEqual([
          Duration.toMillis(IDLE_WAIT),
          undefined,
        ]);
      }),
  );

  it.effect("defers a stopped Node on a host short of memory", () =>
    Effect.gen(function* () {
      const scripts: string[] = [];
      const command = Layer.succeed(RemoteCommand, {
        run: (script) =>
          Effect.sync(() => {
            scripts.push(script);
            return {
              exitCode: 0,
              stderr: "",
              stdout: script.includes("MemAvailable")
                ? "mem_available_kib=0\nmem_total_kib=1000\ncpus=2\nload_1m=0.1"
                : "ActiveState=inactive",
            };
          }),
        spawn: () => Effect.die("no process in this test"),
        target: "test-host",
      });
      const error = yield* Effect.flip(
        drainNode(
          { unitName: "maia-node.service" } as Parameters<typeof drainNode>[0],
          "n",
        ).pipe(Effect.provide(command)),
      );
      expect(error.code).toBe("busy");
      expect(error.message).toContain("0% of the memory");
      expect(scripts).toHaveLength(1);
    }),
  );
});
