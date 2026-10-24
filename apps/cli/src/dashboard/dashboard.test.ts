import assert from "node:assert/strict";
import test from "node:test";

import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import {
  CliArgumentError,
  type CommandContext,
} from "../command-line/index.js";
import { type CliIo, makeCli } from "../index.js";
import { testEnvironment } from "../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../testing/scripted-node.js";

import { showDashboard } from "./dashboard.js";
import {
  type LoadSurface,
  TerminalFailure,
  terminalLayer,
} from "./terminal.js";
import {
  ENTER,
  EXIT,
  makeRig,
  type Rig,
  type RigOptions,
} from "./testing/terminal-rig.js";

const STATUS = "Maia dashboard | profile: default";
const TREE = "The Tree arrives in a later version.";
const SESSION = [["MAIA_SESSION_CREDENTIAL", "session-credential"]] as const;
const dependencies = scriptedDependencies(absentNodeConnector);

type Output = {
  readonly io: CliIo;
  readonly stderr: string[];
  readonly stdout: string[];
};

/** Collects what the command prints; `order` also notes each stderr write. */
const makeOutput = (order: string[] = []): Output => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  return {
    io: {
      stderr: (text) => {
        order.push("stderr");
        return stderr.push(text);
      },
      stdout: (text) => stdout.push(text),
    },
    stderr,
    stdout,
  };
};

/** The CLI over scripted dependencies: no Node, no input stream, the given environment. */
const runCli = async (
  argv: readonly string[],
  variables: readonly (readonly [string, string])[] = [],
) => {
  const output = makeOutput();
  const code = await makeCli(dependencies)(argv, "1.2.3", output.io).pipe(
    Effect.provide(testEnvironment(variables)),
    Effect.runPromise,
  );
  return {
    code,
    stderr: output.stderr.join(""),
    stdout: output.stdout.join(""),
  };
};

const NO_PROFILE: string | undefined = undefined;

const contextOf = (output: Output): CommandContext => ({
  dependencies: dependencies(NO_PROFILE),
  io: output.io,
  json: false,
  version: "1.2.3",
});

/** `maia dashboard` over a rig that plays the terminal; `drive` acts once the screen is up. */
const runInteractive = (
  options: RigOptions,
  drive?: (rig: Rig) => void,
  load?: LoadSurface,
) =>
  Effect.gen(function* () {
    const rig = yield* makeRig(options);
    const output = makeOutput(rig.log);
    const fiber = yield* Effect.forkChild(
      showDashboard([], contextOf(output)).pipe(
        Effect.provide(terminalLayer(rig.host, load ?? rig.load)),
        Effect.provide(testEnvironment([])),
      ),
    );
    yield* Deferred.await(rig.started).pipe(
      Effect.raceFirst(Fiber.await(fiber)),
    );
    yield* Effect.sync(() => {
      drive?.(rig);
    });
    return { exit: yield* Fiber.await(fiber), output, rig };
  }).pipe(Effect.runPromise);

const codeOf = (exit: Exit.Exit<number, CliArgumentError>): number => {
  assert.ok(Exit.isSuccess(exit));
  return exit.value;
};

void test("prints the status line and the Tree notice once for --plain and reads nothing", async () => {
  const result = await runCli(["dashboard", "--plain"]);
  assert.deepEqual(
    [result.code, result.stdout, result.stderr],
    [0, `${STATUS}\n${TREE}\n`, ""],
  );
});

void test("names the profile --profile or MAIA_PROFILE selected", async () => {
  const flag = await runCli(["--profile", "work", "dashboard", "--plain"]);
  assert.equal(flag.code, 0);
  assert.match(flag.stdout, /^Maia dashboard \| profile: work\n/u);
  const environment = await runCli(
    ["dashboard", "--plain"],
    [["MAIA_PROFILE", "from-env"]],
  );
  assert.match(environment.stdout, /profile: from-env\n/u);
});

void test("prints one JSON result for --plain with --json", async () => {
  const result = await runCli(["--json", "dashboard", "--plain"]);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    result: { command: "dashboard", profile: "default" },
  });
});

[["dashboard"], ["dashboard", "--plain"], ["dashboard", "extra"]].forEach(
  (argv) => {
    void test(`exits 77 for '${argv.join(" ")}' under a Session credential, before anything else`, async () => {
      const result = await runCli(argv, SESSION);
      assert.equal(result.code, 77);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /not a Session/u);
    });
  },
);

void test("reports the Session credential refusal as role_denied with --json", async () => {
  const result = await runCli(["--json", "dashboard", "--plain"], SESSION);
  assert.equal(result.code, 77);
  assert.equal(JSON.parse(result.stderr).error.code, "role_denied");
});

[
  ["dashboard", "extra"],
  ["dashboard", "--plain", "extra"],
].forEach((argv) => {
  void test(`exits 64 for '${argv.join(" ")}' and prints nothing`, async () => {
    const result = await runCli(argv);
    assert.equal(result.code, 64);
    assert.equal(result.stdout, "");
    assert.match(
      result.stderr,
      /dashboard does not accept additional arguments\./u,
    );
  });
});

void test("lists the command in help as a source candidate", async () => {
  const result = await runCli(["help", "dashboard"]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /dashboard \[--plain\]/u);
});

void test("draws one static frame and quits 0 on q", async () => {
  const { exit, output, rig } = await runInteractive({}, (running) => {
    running.type("q");
  });
  assert.equal(codeOf(exit), 0);
  assert.deepEqual(rig.frames, [[`${STATUS} | q quits`, TREE]]);
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual([output.stdout, output.stderr], [[], []]);
});

void test("draws one line that states the size when the terminal is below 80x24", async () => {
  const { rig } = await runInteractive(
    { size: { columns: 79, rows: 24 } },
    (running) => {
      running.type("ctrl+c");
    },
  );
  assert.deepEqual(rig.frames, [
    ["Maia dashboard needs a terminal of 80x24 or more; this one is 79x24."],
  ]);
});

const HALF_TERMINALS: readonly (readonly [string, RigOptions])[] = [
  ["standard output is not", { stdoutIsTTY: false }],
  ["standard input is not", { stdinIsTTY: false }],
];

HALF_TERMINALS.forEach(([name, options]) => {
  void test(`exits 64 naming --plain when ${name} a terminal`, async () => {
    const { exit, rig } = await runInteractive(options);
    assert.ok(Exit.isFailure(exit));
    const error = Cause.squash(exit.cause);
    assert.ok(error instanceof CliArgumentError);
    assert.match(error.message, /--plain/u);
    assert.deepEqual(rig.loads, []);
  });
});

void test("returns 130 for a signal without printing", async () => {
  const { exit, output, rig } = await runInteractive({}, (running) => {
    running.emit("SIGTERM");
  });
  assert.equal(codeOf(exit), 130);
  assert.deepEqual([output.stdout, output.stderr], [[], []]);
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
});

void test("exits 70 and says to reinstall when pi-tui is missing", async () => {
  const { exit, output, rig } = await runInteractive(
    {},
    undefined,
    Effect.fail(new TerminalFailure({ reason: "missing" })),
  );
  assert.equal(codeOf(exit), 70);
  assert.match(output.stderr.join(""), /next: reinstall Maia/u);
  assert.deepEqual(rig.written, []);
});

void test("exits 70 and restores the terminal when a callback throws", async () => {
  const { exit, output, rig } = await runInteractive({
    size: {
      columns: 100,
      get rows(): number {
        throw new Error("size failed");
      },
    },
  });
  assert.equal(codeOf(exit), 70);
  assert.match(output.stderr.join(""), /failed while drawing/u);
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual(rig.listening(), []);
});

void test("prints the failure message only after the terminal is restored", async () => {
  const { rig } = await runInteractive({
    size: {
      columns: 100,
      get rows(): number {
        throw new Error("size failed");
      },
    },
  });
  assert.deepEqual(rig.log, ["start", "drain", "stop", "raw false", "stderr"]);
});
