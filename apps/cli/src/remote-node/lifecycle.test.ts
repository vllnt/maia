import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MaiaClientError } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { makeCli } from "../index.js";
import { connectLocalNode } from "../local-node/index.js";
import type { LaunchedNode } from "../local-node/launch/index.js";
import { runWithCliServices } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  scriptedConnection,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

/** An empty runtime folder: the real SDK discovery there finds no Node. */
const EMPTY_RUNTIME = mkdtempSync(join(tmpdir(), "maia-cli-lifecycle-"));
test.after(() => {
  rmSync(EMPTY_RUNTIME, { force: true, recursive: true });
});

/** The SDK's own failure for "no Node runs", from a real discovery. */
const nothingThere = await runWithCliServices(
  Effect.flip(connectLocalNode({ runtimeRootOverride: EMPTY_RUNTIME })),
);

/**
 * The SDK's failure for a Node that answers before its identity checks out,
 * as a starting Node does: the same error class as `nothingThere`, with the
 * `discovery_invalid` reason the SDK gives that Node.
 */
const startingNode = (() => {
  const cause: unknown = Reflect.get(new Object(nothingThere), "cause");
  const make: unknown = Reflect.get(new Object(cause), "constructor");
  assert.equal(typeof make, "function");
  const message = "The discovered Maia local node identity did not match.";
  return new MaiaClientError("transport_failure", message, {
    cause: Reflect.construct(typeof make === "function" ? make : Object, [
      { message, reason: "discovery_invalid" },
    ]),
  });
})();

type Launch = { readonly exits?: number; readonly serves: boolean };

/**
 * One machine's Node as the CLI sees it: discovery finds it while it runs,
 * finds nothing otherwise, and finds one that starts for `startingReads`
 * reads. Each launch starts a new instance unless the test makes it exit.
 */
const fakeMachine = (
  input: {
    readonly launches?: readonly Launch[];
    readonly running?: boolean;
    readonly startingReads?: number;
  } = {},
) => {
  const state = {
    instance: input.running === true ? 1 : 0,
    launched: [] as (string | undefined)[],
    running: input.running === true,
    startingReads: input.startingReads ?? 0,
  };
  const transport = scriptedTransport(() => ({ ok: true, result: {} }));
  const discover = () => {
    if (state.startingReads > 0) {
      state.startingReads -= 1;
      if (state.startingReads === 0) {
        state.instance += 1;
        state.running = true;
      }
      return Effect.fail(startingNode);
    }
    return state.running
      ? Effect.succeed(
          scriptedConnection(transport, {
            ...NODE_STATUS,
            instanceId: `instance_${String(state.instance)}`,
          }),
        )
      : Effect.fail(nothingThere);
  };
  const dependencies = scriptedDependencies(discover, {
    startLocalNode: (profile) =>
      Effect.sync((): LaunchedNode => {
        state.launched.push(profile);
        const launch = input.launches?.[state.launched.length - 1] ?? {
          serves: true,
        };
        if (launch.serves) {
          state.instance += 1;
          state.running = true;
        }
        return {
          exited:
            launch.exits === undefined
              ? Effect.never
              : Effect.succeed(launch.exits),
          via: "process",
        };
      }),
  });
  return { dependencies, state };
};

/**
 * Runs the CLI under a test clock that moves 500 ms per step, 140 steps (70 s
 * of clock time, past the 60 s start deadline). Between steps the real event
 * loop runs once, so lazy imports and discovery settle before the clock
 * moves again.
 */
const run = (
  argv: readonly string[],
  dependencies: ReturnType<typeof fakeMachine>["dependencies"],
) => {
  const out: string[] = [];
  const error: string[] = [];
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      makeCli(dependencies)(argv, "0.0.0-test", {
        stderr: (text) => error.push(text),
        stdout: (text) => out.push(text),
      }),
    );
    const step = Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }),
    ).pipe(Effect.andThen(TestClock.adjust("500 millis")));
    yield* Effect.repeat(step, { times: 139 });
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  return Effect.runPromise(program).then((code) => ({
    code,
    stderr: error.join(""),
    stdout: out.join(""),
  }));
};

void test("node start on a running Node changes nothing and says so", async () => {
  const machine = fakeMachine({ running: true });
  const result = await run(["--json", "node", "start"], machine.dependencies);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    result: {
      command: "node.start",
      result: {
        instanceId: "instance_1",
        lifecycle: "ready",
        profile: "default",
        started: false,
      },
    },
  });
  assert.deepEqual(machine.state.launched, []);
  const text = await run(["node", "start"], machine.dependencies);
  assert.equal(
    text.stdout,
    "The Node of profile default is already running (instance instance_1); nothing changed.\n",
  );
  assert.deepEqual(machine.state.launched, []);
});

void test("node start launches one Node for the profile and waits until it answers ready", async () => {
  const machine = fakeMachine();
  const result = await run(
    ["--profile", "work", "node", "start"],
    machine.dependencies,
  );
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(machine.state.launched, ["work"]);
  assert.equal(
    result.stdout,
    "Started the Node of profile default (instance instance_1).\n",
  );
  const again = await run(
    ["--profile", "work", "node", "start"],
    machine.dependencies,
  );
  assert.equal(again.code, 0);
  assert.deepEqual(machine.state.launched, ["work"]);
});

void test("node start waits for a Node that is starting and launches none beside it", async () => {
  const machine = fakeMachine({ startingReads: 6 });
  const result = await run(["--json", "node", "start"], machine.dependencies);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(machine.state.launched, []);
  assert.match(result.stdout, /"instanceId":"instance_1"/u);
  assert.match(result.stdout, /"started":false/u);
});

void test("node start counts a Node that another start won as running when its own launch loses the lock, and launches no second one", async () => {
  const machine = fakeMachine({ launches: [{ exits: 75, serves: true }] });
  const result = await run(["--json", "node", "start"], machine.dependencies);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"instanceId":"instance_1"/u);
  assert.match(result.stdout, /"started":false/u);
  assert.equal(machine.state.launched.length, 1);
});

void test("node start launches again after a backoff while a launch exits with a temporary failure and nothing serves", async () => {
  const machine = fakeMachine({
    launches: [
      { exits: 75, serves: false },
      { exits: 75, serves: false },
    ],
  });
  const result = await run(["--json", "node", "start"], machine.dependencies);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(machine.state.launched.length, 3);
  assert.match(result.stdout, /"started":true/u);
});

void test("node start reports at once a Node that exits before it is ready with any other code", async () => {
  const machine = fakeMachine({ launches: [{ exits: 70, serves: false }] });
  const result = await run(
    ["--json", "--profile", "work", "node", "start"],
    machine.dependencies,
  );
  assert.equal(result.code, 69);
  assert.equal(machine.state.launched.length, 1);
  assert.match(result.stderr, /"code":"node_unavailable"/u);
  assert.match(result.stderr, /exited with code 70/u);
  assert.match(result.stderr, /'maia-node --profile work'/u);
});

void test("node start gives up on a Node that never answers ready at the 60 s deadline", async () => {
  const machine = fakeMachine({ launches: [{ serves: false }] });
  const result = await run(
    ["--json", "--profile", "work", "node", "start"],
    machine.dependencies,
  );
  assert.equal(result.code, 74);
  assert.equal(machine.state.launched.length, 1);
  assert.match(result.stderr, /"code":"deadline_exceeded"/u);
  assert.match(result.stderr, /within 60 s/u);
  assert.match(result.stderr, /'maia --profile work node status'/u);
});

void test("node start refuses arguments", async () => {
  const machine = fakeMachine({ running: true });
  const result = await run(["node", "start", "now"], machine.dependencies);
  assert.equal(result.code, 64);
});

void test("node start without a launcher reports an internal error, not a usage error", async () => {
  const machine = fakeMachine();
  const result = await run(["--json", "node", "start"], (profile, remote) => ({
    ...machine.dependencies(profile, remote),
    startLocalNode: undefined,
  }));
  assert.notEqual(result.code, 64);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /"code":"internal_error"/u);
});
