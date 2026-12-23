import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MaiaClientError, type ProtocolError } from "@maiaos/sdk";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import type { CliDependencyResolver } from "../../cli/index.js";
import { makeCli } from "../../index.js";
import { connectLocalNode } from "../../local-node/index.js";
import type { LaunchedNode } from "../../local-node/launch/index.js";
import { runWithCliServices } from "../../testing/cli.js";
import { NODE_STATUS } from "../../testing/node-status.js";
import {
  scriptedConnection,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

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
 * The SDK's failure for a runtime root no Node can create, from a real
 * discovery: a part of its path is a regular file.
 */
const unusableRoot = await (() => {
  const blocker = join(EMPTY_RUNTIME, "blocker");
  writeFileSync(blocker, "");
  return runWithCliServices(
    Effect.flip(
      connectLocalNode({ runtimeRootOverride: join(blocker, "root") }),
    ),
  );
})();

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

/**
 * The SDK's failure for a status read that got no answer, as a read of the
 * descriptor a crashed Node left behind gets: its endpoint refuses the
 * connection after the request went out.
 */
const noAnswer = new MaiaClientError(
  "outcome_unknown",
  "The Maia Node API request outcome is unknown.",
);

type Launch = {
  /** The error the launched Node wrote to its error file before it exited. */
  readonly error?: ProtocolError;
  readonly exits?: number;
  readonly serves: boolean;
};

type Machine = {
  readonly dependencies: CliDependencyResolver;
  /** The status reads in flight. */
  readonly state: { reads: number };
};

/**
 * Counts the status reads in flight. A read takes real time: it loads its
 * module and reads `config.toml` from the disk before it asks the connector,
 * and `slowRead` adds that much real time to it.
 */
const countedReads =
  (
    scripted: CliDependencyResolver,
    state: Machine["state"],
    slowRead?: Duration.Input,
  ): CliDependencyResolver =>
  (profile, remote) => {
    const resolved = scripted(profile, remote);
    const delay =
      slowRead === undefined
        ? Effect.void
        : TestClock.withLive(Effect.sleep(slowRead));
    const read = Effect.andThen(delay, () => resolved.readStatus());
    return {
      ...resolved,
      readStatus: () =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            state.reads += 1;
          }),
          () => read,
          () =>
            Effect.sync(() => {
              state.reads -= 1;
            }),
        ),
    };
  };

/**
 * One machine's Node as the CLI sees it: discovery finds it while it runs,
 * finds nothing otherwise, and finds one that starts for `startingReads`
 * reads. Each launch starts a new instance unless the test makes it exit.
 */
const fakeMachine = (
  input: {
    /** A Node crashed and left its descriptor: a read while none runs gets no answer. */
    readonly crashed?: boolean;
    readonly launches?: readonly Launch[];
    readonly running?: boolean;
    /** Reads that a running Node leaves without an answer. */
    readonly silentReads?: number;
    readonly slowRead?: Duration.Input;
    readonly startingReads?: number;
    /** The runtime root is a path under a regular file. */
    readonly unusable?: boolean;
  } = {},
) => {
  const state = {
    discoveries: 0,
    instance: input.running === true ? 1 : 0,
    launched: [] as (string | undefined)[],
    reads: 0,
    running: input.running === true,
    silentReads: input.silentReads ?? 0,
    startingReads: input.startingReads ?? 0,
  };
  const transport = scriptedTransport(() => ({ ok: true, result: {} }));
  const discover = () => {
    state.discoveries += 1;
    if (input.unusable === true) return Effect.fail(unusableRoot);
    if (state.startingReads > 0) {
      state.startingReads -= 1;
      if (state.startingReads === 0) {
        state.instance += 1;
        state.running = true;
      }
      return Effect.fail(startingNode);
    }
    if (state.running && state.silentReads > 0) {
      state.silentReads -= 1;
      return Effect.fail(noAnswer);
    }
    if (!state.running && input.crashed === true) return Effect.fail(noAnswer);
    return state.running
      ? Effect.succeed(
          scriptedConnection(transport, {
            ...NODE_STATUS,
            instanceId: `instance_${String(state.instance)}`,
          }),
        )
      : Effect.fail(nothingThere);
  };
  const scripted = scriptedDependencies(discover, {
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
              : Effect.succeed({
                  code: launch.exits,
                  ...(launch.error === undefined
                    ? {}
                    : { error: launch.error }),
                }),
          via: "process",
        };
      }),
  });
  const dependencies = countedReads(scripted, state, input.slowRead);
  return { dependencies, state };
};

/** The clock steps a command may take: 120 s of clock time, twice the start deadline. */
const STEPS = 240;

/** One turn of the real event loop. */
const turn = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

/**
 * Moves the test clock 500 ms once no status read is in flight. A read takes
 * real time, and a clock that moved during one would reach the 60 s start
 * deadline before a slow disk answered.
 */
const step = (machine: Machine) =>
  Effect.repeat(turn, { until: () => machine.state.reads === 0 }).pipe(
    Effect.andThen(TestClock.adjust("500 millis")),
  );

/** Runs the CLI under a test clock that `step` moves until the command ends. */
const run = (argv: readonly string[], machine: Machine) => {
  const out: string[] = [];
  const error: string[] = [];
  const program = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      makeCli(machine.dependencies)(argv, "0.0.0-test", {
        stderr: (text) => error.push(text),
        stdout: (text) => out.push(text),
      }),
    );
    const unended = Effect.repeat(step(machine), { times: STEPS - 1 }).pipe(
      Effect.andThen(Effect.fail(new Error("The command did not end."))),
    );
    return yield* Effect.raceFirst(Fiber.join(fiber), unended);
  }).pipe(Effect.provide(TestClock.layer()));
  return Effect.runPromise(program).then((code) => ({
    code,
    stderr: error.join(""),
    stdout: out.join(""),
  }));
};

void test("node start on a running Node changes nothing and says so", async () => {
  const machine = fakeMachine({ running: true });
  const result = await run(["--json", "node", "start"], machine);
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
  const text = await run(["node", "start"], machine);
  assert.equal(
    text.stdout,
    "The Node of profile default is already running (instance instance_1); nothing changed.\n",
  );
  assert.deepEqual(machine.state.launched, []);
});

void test("node start launches one Node for the profile and waits until it answers ready", async () => {
  const machine = fakeMachine();
  const result = await run(["--profile", "work", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(machine.state.launched, ["work"]);
  assert.equal(
    result.stdout,
    "Started the Node of profile default (instance instance_1).\n",
  );
  const again = await run(["--profile", "work", "node", "start"], machine);
  assert.equal(again.code, 0);
  assert.deepEqual(machine.state.launched, ["work"]);
});

void test("node start launches a Node when the last one crashed and left its descriptor behind", async () => {
  const machine = fakeMachine({ crashed: true });
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(machine.state.launched, [undefined]);
  assert.match(result.stdout, /"instanceId":"instance_1"/u);
  assert.match(result.stdout, /"started":true/u);
});

void test("node start keeps a live Node that gave no answer: the launch beside it loses the lock and the start reports that Node", async () => {
  const losesTheLock = { exits: 75, serves: false };
  const machine = fakeMachine({
    launches: [losesTheLock, losesTheLock, losesTheLock],
    running: true,
    silentReads: 2,
  });
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"instanceId":"instance_1"/u);
  assert.match(result.stdout, /"started":false/u);
  assert.equal(machine.state.instance, 1);
});

void test("node start refuses at once a runtime root no Node can create, and launches nothing", async () => {
  const machine = fakeMachine({ unusable: true });
  const result = await run(["--json", "node", "start"], machine);
  assert.deepEqual(machine.state.launched, []);
  assert.equal(machine.state.discoveries, 1, "one look, no wait");
  const { error } = JSON.parse(result.stderr) as {
    error: { code: string; message: string; retryable: boolean };
  };
  assert.equal(error.code, "node_unavailable");
  assert.equal(error.retryable, false);
  assert.match(error.message, /runtime\.root/u);
  assert.equal(result.code, 69);
});

void test("node start waits for a Node that is starting and launches none beside it", async () => {
  const machine = fakeMachine({ startingReads: 6 });
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(machine.state.launched, []);
  assert.match(result.stdout, /"instanceId":"instance_1"/u);
  assert.match(result.stdout, /"started":false/u);
});

void test("node start waits for a starting Node whose every status read takes 20 ms of real time", async () => {
  const machine = fakeMachine({ slowRead: "20 millis", startingReads: 6 });
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(machine.state.launched, []);
  assert.match(result.stdout, /"started":false/u);
});

void test("node start counts a Node that another start won as running when its own launch loses the lock, and launches no second one", async () => {
  const machine = fakeMachine({ launches: [{ exits: 75, serves: true }] });
  const result = await run(["--json", "node", "start"], machine);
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
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(machine.state.launched.length, 3);
  assert.match(result.stdout, /"started":true/u);
});

void test("node start reports at once a Node that exits before it is ready with any other code", async () => {
  const machine = fakeMachine({ launches: [{ exits: 70, serves: false }] });
  const result = await run(
    ["--json", "--profile", "work", "node", "start"],
    machine,
  );
  assert.equal(result.code, 69);
  assert.equal(machine.state.launched.length, 1);
  assert.match(result.stderr, /"code":"node_unavailable"/u);
  assert.match(result.stderr, /exited with code 70/u);
  assert.match(result.stderr, /'maia-node --profile work'/u);
});

/** The refusal `maia-node` gives for a worker package a login umask of 002 left group-writable. */
const WRITABLE_PACKAGE: ProtocolError = {
  code: "path_invalid",
  message:
    "The managed Pi worker package is writable by group or others, as an install under a login umask of 002 leaves it. Remove that access, then start the Node again: chmod -R go-w '/opt/maia/agent'.",
  retryable: false,
};

void test("node start shows the reason a Node that exits before it is ready wrote, as JSON and for a person", async () => {
  const launch = { error: WRITABLE_PACKAGE, exits: 70, serves: false };
  const json = await run(
    ["--json", "--profile", "work", "node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.equal(json.code, 69);
  assert.deepEqual(JSON.parse(json.stderr), {
    error: {
      code: "node_unavailable",
      message: `The Node did not start: ${WRITABLE_PACKAGE.message}`,
      retryable: false,
    },
    ok: false,
  });
  const human = await run(
    ["--profile", "work", "node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.equal(human.code, 69);
  assert.match(
    human.stderr,
    /The Node did not start: The managed Pi worker package is writable by group or others/u,
  );
  assert.doesNotMatch(human.stderr, /exited with code/u);
});

/** The same refusal for a package installed under the person's home folder. */
const homeInstall = (home: string): ProtocolError => ({
  ...WRITABLE_PACKAGE,
  message: `The managed Pi worker package is writable by group or others. Remove that access, then start the Node again: chmod -R go-w '${home}/.local/share/pnpm/global/5/node_modules/@maiaos/agent'.`,
});

/** Runs a start whose Node refuses with a path under `home`, as JSON and for a person. */
const refusesUnder = async (home: string) => {
  const launch = { error: homeInstall(home), exits: 70, serves: false };
  const json = await run(
    ["--json", "node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.equal(json.code, 69);
  assert.deepEqual(JSON.parse(json.stderr), {
    error: {
      code: "node_unavailable",
      message:
        "The Node did not start: The managed Pi worker package is writable by group or others. Remove that access, then start the Node again: chmod -R go-w '~/.local/share/pnpm/global/5/node_modules/@maiaos/agent'.",
      retryable: false,
    },
    ok: false,
  });
  assert.doesNotMatch(json.stderr, /someone/u);
  const human = await run(
    ["node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.match(
    human.stderr,
    new RegExp(`chmod -R go-w '${home}/\\.local/share/pnpm/`, "u"),
  );
};

void test("node start names the home folder of a relayed path ~ in JSON and keeps the whole path for a person", async () => {
  await refusesUnder("/home/someone");
  await refusesUnder("/Users/someone");
});

void test("node start keeps a path that only holds a home-like folder further down", async () => {
  const launch = {
    error: {
      ...WRITABLE_PACKAGE,
      message: "chmod -R go-w '/srv/home/x/agent'",
    },
    exits: 70,
    serves: false,
  };
  const json = await run(
    ["--json", "node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.deepEqual(JSON.parse(json.stderr), {
    error: {
      code: "node_unavailable",
      message: "The Node did not start: chmod -R go-w '/srv/home/x/agent'",
      retryable: false,
    },
    ok: false,
  });
});

/** A refusal at the protocol's 1024 characters, cut with `...` as `maia-node` cuts it. */
const atLimit = (home: string): ProtocolError => {
  const { message } = homeInstall(home);
  return {
    ...WRITABLE_PACKAGE,
    message: `${message} ${"y".repeat(1024)}`.slice(0, 1021) + "...",
  };
};

void test("node start cuts a Node's reason that runs past the message limit to fit it, ending in ..., with each home folder ~ in JSON", async () => {
  const launch = { error: atLimit("/home/someone"), exits: 70, serves: false };
  const json = await run(
    ["--json", "node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.equal(json.code, 69);
  const shown = `The Node did not start: The managed Pi worker package is writable by group or others. Remove that access, then start the Node again: chmod -R go-w '~/.local/share/pnpm/global/5/node_modules/@maiaos/agent'. ${"y".repeat(803)}...`;
  assert.equal(shown.length, 1024 - "/home/someone".length + "~".length);
  assert.deepEqual(JSON.parse(json.stderr), {
    error: { code: "node_unavailable", message: shown, retryable: false },
    ok: false,
  });
  const human = await run(
    ["node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.match(human.stderr, /'\/home\/someone\/\.local\/share\/pnpm\//u);
  assert.match(human.stderr, /y\.\.\.\n?$/u);
});

void test("node start never cuts a long reason between the halves of a surrogate pair", async () => {
  const launch = {
    error: {
      ...WRITABLE_PACKAGE,
      message: `${"x".repeat(996)}${"\u{1F600}".repeat(20)}`,
    },
    exits: 70,
    serves: false,
  };
  const json = await run(
    ["--json", "node", "start"],
    fakeMachine({ launches: [launch] }),
  );
  assert.deepEqual(JSON.parse(json.stderr), {
    error: {
      code: "node_unavailable",
      message: `The Node did not start: ${"x".repeat(996)}...`,
      retryable: false,
    },
    ok: false,
  });
});

void test("node start gives up on a Node that never answers ready at the 60 s deadline", async () => {
  const machine = fakeMachine({ launches: [{ serves: false }] });
  const result = await run(
    ["--json", "--profile", "work", "node", "start"],
    machine,
  );
  assert.equal(result.code, 74);
  assert.equal(machine.state.launched.length, 1);
  assert.match(result.stderr, /"code":"deadline_exceeded"/u);
  assert.match(result.stderr, /within 60 s/u);
  assert.match(result.stderr, /'maia --profile work node status'/u);
});

void test("node start refuses arguments", async () => {
  const machine = fakeMachine({ running: true });
  const result = await run(["node", "start", "now"], machine);
  assert.equal(result.code, 64);
});

void test("node start without a launcher reports an internal error, not a usage error", async () => {
  const machine = fakeMachine();
  const result = await run(["--json", "node", "start"], {
    ...machine,
    dependencies: (profile, remote) => ({
      ...machine.dependencies(profile, remote),
      startLocalNode: undefined,
    }),
  });
  assert.notEqual(result.code, 64);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /"code":"internal_error"/u);
});
