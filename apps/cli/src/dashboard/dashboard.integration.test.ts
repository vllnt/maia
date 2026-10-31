import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants } from "node:os";
import process from "node:process";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";

import { isLinuxScript, startPty, stopAll } from "./testing/script-pty.js";

/**
 * The built `maia dashboard`: on a pseudo-terminal a signal ends it with 130
 * and a throw inside a pi-tui callback with 70, and each restores the
 * terminal; Ctrl-Z restores it and stops the job until a shell continues it,
 * or enters again at once where no shell has job control; without a terminal
 * it exits 64 and `--plain` prints once.
 */

// A hang guard, never the assertion: a test ends on output or exit.
const HANG_GUARD_MS = 60_000;
const MAIA = fileURLToPath(new URL("../../dist/bin/maia.mjs", import.meta.url));
const FAULT = fileURLToPath(
  new URL("testing/fault-dashboard.js", import.meta.url),
);
const READY = "The Tree arrives in a later version.";
const ENTERED = "\u001B[?1049h";
const LEFT = "\u001B[?1049l";
const OPTIONS = { timeout: HANG_GUARD_MS };
const CTRL_Z = "\u001A";
/** Where the shell echoes a job's status: a job SIGTSTP stopped is 128 plus the signal. */
const STOP_MARK = "maia-stopped:";
const STOPPED = `${STOP_MARK}${String(128 + constants.signals.SIGTSTP)}`;
const END_MARK = "maia-ended:";
const ENDED = `${END_MARK}0`;
/**
 * The CLI under a wrapper, as `pnpm` or `sh -c` would run it: the CLI is not
 * the wrapper's last command, so the wrapper never becomes it.
 */
const WRAPPED = `"$0" "$1" dashboard; exit $?`;
const LINUX_SCRIPT = {
  ...OPTIONS,
  skip: !isLinuxScript() && "BSD script reads /dev/null, so it cannot type",
};

afterEach(stopAll);

/** What a clean end writes: the reset of each of the five modes pi-tui turns on. */
const RESETS = [
  LEFT,
  "\u001B[?7h",
  "\u001B[?25h",
  "\u001B[?2004l",
  "\u001B[<u",
];

/** Every reset appears, and the alternate screen ends once. */
const assertReset = (written: string): void => {
  RESETS.forEach((reset) => {
    assert.ok(written.includes(reset), JSON.stringify(reset));
  });
  assert.equal(written.split(LEFT).length, 2);
};

/** The built CLI with no terminal on standard input and output. */
const runPiped = (arguments_: readonly string[]) => {
  const run = spawnSync(process.execPath, [MAIA, ...arguments_], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: HANG_GUARD_MS,
  });
  return { code: run.status, stderr: run.stderr, stdout: run.stdout };
};

["SIGTERM", "SIGHUP"].forEach((signal) => {
  void test(
    `ends 130 on ${signal} and leaves every mode reset`,
    OPTIONS,
    async () => {
      const pty = startPty([process.execPath, MAIA, "dashboard"]);
      await pty.until(READY);
      const before = pty.output();
      process.kill(pty.pid(), signal);
      assert.equal(await pty.exited, 130);
      assert.ok(before.includes(ENTERED));
      assertReset(pty.output().slice(before.length));
    },
  );
});

void test(
  "under a job-control shell Ctrl-Z stops the job until fg enters again, and q ends 0",
  LINUX_SCRIPT,
  async () => {
    const pty = startPty([
      "sh",
      "-m",
      "-c",
      `sh -c '${WRAPPED}' "$0" "$1"; echo ${STOP_MARK}$?; fg; echo ${END_MARK}$?`,
      process.execPath,
      MAIA,
    ]);
    await pty.until(READY);
    const typed = pty.output().length;
    pty.type(CTRL_Z);
    await pty.until(STOPPED, typed);
    const stopped = pty.output().indexOf(STOPPED, typed);
    const suspended = pty.output().slice(typed, stopped);
    assertReset(suspended);
    assert.ok(!suspended.includes(ENTERED), "entered before the job stopped");
    await pty.until(READY, stopped);
    pty.type("q");
    await pty.until(ENDED, stopped);
    assert.equal(await pty.exited, 0);
  },
);

void test(
  "in a Maia terminal pane Ctrl-Z stops nothing, even under a job-control shell, and q ends 0",
  LINUX_SCRIPT,
  async () => {
    const pty = startPty([
      "sh",
      "-m",
      "-c",
      `MAIA_TERMINAL_PANE=1 sh -c '${WRAPPED}' "$0" "$1"; echo ${END_MARK}$?`,
      process.execPath,
      MAIA,
    ]);
    await pty.until(READY);
    const typed = pty.output().length;
    pty.type(CTRL_Z);
    pty.type("q");
    await pty.until(ENDED, typed);
    assert.equal(await pty.exited, 0);
    assert.ok(
      !pty.output().slice(typed).includes(STOP_MARK),
      "the job stopped",
    );
  },
);

void test(
  "without job control Ctrl-Z enters again at once, and q ends 0",
  LINUX_SCRIPT,
  async () => {
    const pty = startPty([
      "sh",
      "-c",
      `"$0" "$1" dashboard; echo ${END_MARK}$?`,
      process.execPath,
      MAIA,
    ]);
    await pty.until(READY);
    const typed = pty.output().length;
    pty.type(CTRL_Z);
    await pty.until(LEFT, typed);
    const left = pty.output().indexOf(LEFT, typed);
    await pty.until(READY, left);
    assertReset(pty.output().slice(typed, pty.output().indexOf(ENTERED, left)));
    pty.type("q");
    await pty.until(ENDED, left);
    assert.equal(await pty.exited, 0);
  },
);

void test(
  "ends 70 and restores the terminal when a pi-tui callback throws",
  OPTIONS,
  async () => {
    const pty = startPty([process.execPath, FAULT]);
    assert.equal(await pty.exited, 70);
    const output = pty.output();
    assert.match(output, /The dashboard failed while drawing/u);
    assert.ok(output.includes(ENTERED));
    assertReset(output);
    assert.ok(output.lastIndexOf(LEFT) > output.lastIndexOf(ENTERED));
  },
);

void test(
  "exits 64 and names --plain when standard input and output are not a terminal",
  OPTIONS,
  () => {
    const result = runPiped(["dashboard"]);
    assert.equal(result.code, 64);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /pass --plain for plain text/u);
  },
);

void test(
  "prints the same static text once with --plain and exits 0",
  OPTIONS,
  () => {
    const result = runPiped(["dashboard", "--plain"]);
    assert.deepEqual(
      [result.code, result.stdout, result.stderr],
      [0, `Maia dashboard | profile: default\n${READY}\n`, ""],
    );
  },
);
