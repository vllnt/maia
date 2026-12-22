import assert from "node:assert/strict";
import test from "node:test";

import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import {
  ENTER,
  EXIT,
  makeRig,
  type Rig,
  type RigOptions,
} from "../testing/terminal-rig.js";

import {
  DashboardTerminal,
  type Screen,
  TerminalFailure,
  terminalLayer,
} from "./terminal.js";

const SCREEN: Screen = {
  quitKeys: ["q", "ctrl+c"],
  render: ({ columns, rows }) => [`frame ${String(columns)}x${String(rows)}`],
};

/** Runs the adapter over a rig; `drive` acts once the screen is up. */
const runRig = (
  options: RigOptions,
  drive?: (rig: Rig) => void,
  screen: Screen = SCREEN,
) =>
  Effect.gen(function* () {
    const rig = yield* makeRig(options);
    const fiber = yield* Effect.forkChild(
      DashboardTerminal.use((terminal) => terminal.run(screen)).pipe(
        Effect.provide(terminalLayer(rig.host, rig.load)),
      ),
    );
    yield* Deferred.await(rig.started).pipe(
      Effect.raceFirst(Fiber.await(fiber)),
    );
    yield* Effect.sync(() => {
      drive?.(rig);
    });
    return { exit: yield* Fiber.await(fiber), rig };
  }).pipe(Effect.runPromise);

const code = (exit: Exit.Exit<number, TerminalFailure>): number => {
  assert.ok(Exit.isSuccess(exit));
  return exit.value;
};

const failureReason = (exit: Exit.Exit<number, TerminalFailure>): string => {
  assert.ok(Exit.isFailure(exit));
  const error = Cause.squash(exit.cause);
  assert.ok(error instanceof TerminalFailure);
  return error.reason;
};

const occurrences = (text: string, part: string): number =>
  text.split(part).length - 1;

const RESTORED = ["start", "drain", "stop", "raw false"];
/**
 * A suspend leaves, sends SIGTSTP to the whole process group, as the
 * terminal's suspend key does, with no listener of its own left to catch it,
 * then enters again once `kill` returns.
 */
const SUSPENDED = ["start", "stop", "raw false", "kill 0 SIGTSTP", "start"];
const FRAME = ["frame 100x30"];

const listensToStop = (rig: Rig): boolean =>
  rig.listening().includes("SIGTSTP");

void test("shows the frame, ends 0 on q and leaves nothing behind", async () => {
  const { exit, rig } = await runRig({}, (running) => {
    running.type("q");
  });
  assert.equal(code(exit), 0);
  assert.deepEqual(rig.frames, [["frame 100x30"]]);
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual(rig.log, RESTORED);
  assert.deepEqual(rig.listening(), []);
});

void test("ignores input that is not a quit key", async () => {
  const { exit, rig } = await runRig({}, (running) => {
    running.type("x");
    running.type("a");
    assert.deepEqual(running.log, ["start"]);
    running.type("q");
  });
  assert.equal(code(exit), 0);
  assert.deepEqual(rig.log, RESTORED);
});

["SIGINT", "SIGTERM", "SIGHUP"].forEach((name) => {
  void test(`returns 130 for ${name} and resets the modes once`, async () => {
    const { exit, rig } = await runRig({}, (running) => {
      running.emit(name);
    });
    assert.equal(code(exit), 130);
    assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
    assert.deepEqual(rig.log, RESTORED);
    assert.deepEqual(rig.listening(), []);
  });
});

void test("keeps the first ending when a signal and a quit key both arrive", async () => {
  const { exit } = await runRig({}, (running) => {
    running.emit("SIGTERM");
    running.type("q");
  });
  assert.equal(code(exit), 130);
});

void test("resets each mode that is still on once when the surface does not", async () => {
  const { exit, rig } = await runRig({ leavesModes: true }, (running) => {
    running.type("q");
  });
  assert.equal(code(exit), 0);
  const written = rig.written.join("");
  assert.equal(written, `${ENTER}${EXIT}`);
  [
    "\u001B[?1049l",
    "\u001B[?7h",
    "\u001B[?25h",
    "\u001B[?2004l",
    "\u001B[<u",
  ].forEach((reset) => {
    assert.equal(occurrences(written, reset), 1, reset);
  });
  assert.deepEqual(rig.log, RESTORED);
});

void test("resets nothing but the modes that the surface turned on", async () => {
  const { rig } = await runRig(
    { leavesModes: true, modes: "\u001B[?1049h\u001B[?25l" },
    (running) => {
      running.type("q");
    },
  );
  assert.equal(
    rig.written.join(""),
    "\u001B[?1049h\u001B[?25l\u001B[?25h\u001B[?1049l",
  );
});

void test("fails with the callback reason when a render throws, then restores", async () => {
  const frames = { drawn: 0 };
  const screen: Screen = {
    ...SCREEN,
    render: () => {
      frames.drawn += 1;
      if (frames.drawn > 1) throw new Error("render failed");
      return ["first"];
    },
  };
  const { exit, rig } = await runRig(
    {},
    (running) => {
      assert.deepEqual(running.paint(), []);
    },
    screen,
  );
  assert.equal(failureReason(exit), "callback");
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual(rig.log, RESTORED);
  assert.deepEqual(rig.listening(), []);
});

void test("fails with the callback reason when an input handler throws", async () => {
  const screen: Screen = {
    ...SCREEN,
    get quitKeys(): never {
      throw new Error("keys failed");
    },
  };
  const { exit, rig } = await runRig(
    {},
    (running) => {
      running.type("q");
    },
    screen,
  );
  assert.equal(failureReason(exit), "callback");
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
});

void test("restores the modes a throwing start turned on", async () => {
  const { exit, rig } = await runRig({
    leavesModes: true,
    startThrows: "first",
  });
  assert.equal(failureReason(exit), "callback");
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual(rig.listening(), []);
});

void test("stops the group at SIGTSTP, then enters again once kill returns", async () => {
  const { exit, rig } = await runRig({}, (running) => {
    running.emit("SIGTSTP");
    assert.deepEqual(running.log, SUSPENDED);
    assert.equal(running.written.join(""), `${ENTER}${EXIT}${ENTER}`);
    assert.deepEqual(running.frames, [FRAME, FRAME]);
    assert.equal(listensToStop(running), true);
    running.type("q");
  });
  assert.equal(code(exit), 0);
  assert.deepEqual(rig.log, [...SUSPENDED, "drain", "stop", "raw false"]);
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}${ENTER}${EXIT}`);
  assert.deepEqual(rig.listening(), []);
});

void test("suspends at each Ctrl-Z as at SIGTSTP", async () => {
  const { exit, rig } = await runRig({}, (running) => {
    running.type("ctrl+z");
    assert.deepEqual(running.log, SUSPENDED);
    running.type("ctrl+z");
    assert.deepEqual(running.log, [...SUSPENDED, ...SUSPENDED.slice(1)]);
    running.type("q");
  });
  assert.equal(code(exit), 0);
  assert.equal(
    rig.written.join(""),
    `${ENTER}${EXIT}${ENTER}${EXIT}${ENTER}${EXIT}`,
  );
});

void test("ignores Ctrl-Z on Windows, which has no job control", async () => {
  const { exit, rig } = await runRig({ platform: "win32" }, (running) => {
    running.type("ctrl+z");
    assert.deepEqual(running.log, ["start"]);
    running.type("q");
  });
  assert.equal(code(exit), 0);
  assert.deepEqual(rig.log, RESTORED);
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
});

void test("ignores SIGTSTP and Ctrl-Z in a Maia terminal pane, where no shell could continue the stop", async () => {
  const { exit, rig } = await runRig(
    { env: { ["MAIA_TERMINAL_PANE"]: "1" } },
    (running) => {
      running.type("ctrl+z");
      running.emit("SIGTSTP");
      assert.deepEqual(running.log, ["start"]);
      running.type("q");
    },
  );
  assert.equal(code(exit), 0);
  assert.deepEqual(rig.log, RESTORED);
});

void test("restores every mode and fails with the callback reason when stop throws", async () => {
  const { exit, rig } = await runRig({ stopThrows: true }, (running) => {
    running.type("q");
  });
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual(rig.log, RESTORED);
  assert.deepEqual(rig.listening(), []);
  assert.equal(failureReason(exit), "callback");
});

void test("restores before it fails and never stops the process when stop throws at SIGTSTP", async () => {
  const { exit, rig } = await runRig({ stopThrows: true }, (running) => {
    running.emit("SIGTSTP");
  });
  assert.equal(failureReason(exit), "callback");
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual(rig.log, [
    "start",
    "stop",
    "raw false",
    "drain",
    "stop",
    "raw false",
  ]);
  assert.deepEqual(rig.listening(), []);
});

void test("fails with the callback reason and restores when start throws on entering again", async () => {
  const { exit, rig } = await runRig({ startThrows: "resume" }, (running) => {
    running.emit("SIGTSTP");
  });
  assert.equal(failureReason(exit), "callback");
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}${ENTER}${EXIT}`);
  assert.deepEqual(rig.log.slice(-3), ["drain", "stop", "raw false"]);
  assert.deepEqual(rig.listening(), []);
});

void test("detaches, stops and resets every mode when drain rejects", async () => {
  const { exit, rig } = await runRig({ drainRejects: true }, (running) => {
    running.type("q");
  });
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
  assert.deepEqual(rig.log, RESTORED);
  assert.deepEqual(rig.listening(), []);
  assert.equal(failureReason(exit), "callback");
});

void test("resets synchronously at exit", async () => {
  const { rig } = await runRig({ leavesModes: true }, (running) => {
    running.emit("exit");
    assert.equal(running.written.join(""), `${ENTER}${EXIT}`);
    assert.deepEqual(running.log, ["start", "raw false"]);
    running.emit("SIGTERM");
  });
  assert.equal(rig.written.join(""), `${ENTER}${EXIT}`);
});

void test("ignores EIO from a raw-mode change on a terminal that has gone", async () => {
  const { exit, rig } = await runRig({}, (running) => {
    running.gone = true;
    running.emit("exit");
    running.emit("SIGHUP");
  });
  assert.equal(code(exit), 130);
  assert.deepEqual(rig.listening(), []);
});

void test("rethrows any other raw-mode error and still detaches", async () => {
  const { exit, rig } = await runRig({ goneCode: "EACCES" }, (running) => {
    running.gone = true;
    assert.throws(() => {
      running.emit("exit");
    }, /EACCES/u);
    running.gone = false;
    running.emit("SIGTERM");
  });
  assert.equal(code(exit), 130);
  assert.deepEqual(rig.listening(), []);
});

void test("fails before it loads pi-tui when input and output are not a terminal", async () => {
  const { exit, rig } = await runRig({
    stdinIsTTY: false,
    stdoutIsTTY: false,
  });
  assert.equal(failureReason(exit), "no-terminal");
  assert.deepEqual(rig.loads, []);
  assert.deepEqual(rig.log, []);
  assert.deepEqual(rig.listening(), []);
});
