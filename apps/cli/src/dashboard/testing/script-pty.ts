import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import process from "node:process";

/**
 * A command on a pseudo-terminal that `script(1)` provides: util-linux on
 * Linux, BSD on macOS. Both ship with the CI images and need no dependency.
 */

// A hang guard, never the assertion: every wait is on output.
const HANG_GUARD_MS = 20_000;
const PID_MARK = "maia-pid:";

export type Pty = {
  /** The exit code of the command: `script` reports it on both flavors. */
  readonly exited: Promise<null | number>;
  readonly output: () => string;
  /** The process to signal: the shell becomes the command, so the pid holds. */
  readonly pid: () => number;
  /** Types on the terminal, which util-linux script reads and BSD script does not. */
  readonly type: (input: string) => void;
  /** Waits for the marker at or after `from` in the output. */
  readonly until: (marker: string, from?: number) => Promise<void>;
};

const live = new Set<ChildProcess>();

/** Kills every command still running. */
export const stopAll = (): void => {
  live.forEach((child) => child.kill("SIGKILL"));
  live.clear();
};

/** util-linux prints its version; BSD script rejects the option. */
export const isLinuxScript = (): boolean => {
  const probe = spawnSync("script", ["--version"], { encoding: "utf8" });
  assert.equal(probe.error, undefined, "script(1) is required for this test");
  return probe.stdout.includes("util-linux");
};

const quote = (word: string): string =>
  `'${word.replaceAll("'", String.raw`'\''`)}'`;

/** Sizes the terminal, names the process to signal, then becomes the command. */
const commandLine = (argv: readonly string[]): string =>
  `stty rows 30 cols 100; echo ${PID_MARK}$$; exec ${argv.map(quote).join(" ")}`;

const scriptArguments = (linuxScript: boolean, line: string): string[] =>
  linuxScript
    ? ["-q", "-e", "-c", line, "/dev/null"]
    : ["-q", "/dev/null", "sh", "-c", line];

/**
 * Run from a Maia terminal pane, the tests would inherit its pane flag and
 * the dashboard would ignore Ctrl-Z; a test that wants the flag sets it.
 */
const NOT_INHERITED = new Set([
  "MAIA_SESSION_CREDENTIAL",
  "MAIA_TERMINAL_PANE",
]);

const environment = (): NodeJS.ProcessEnv =>
  Object.fromEntries([
    ...Object.entries(process.env).filter(([name]) => !NOT_INHERITED.has(name)),
    ["TERM", "xterm-256color"],
  ]);

/**
 * BSD script calls tcgetattr on its input and fails on the socket a spawn
 * pipe is, so it reads /dev/null; util-linux accepts the open pipe.
 */
const launch = (argv: readonly string[]): ChildProcess => {
  const linuxScript = isLinuxScript();
  const child = spawn(
    "script",
    scriptArguments(linuxScript, commandLine(argv)),
    {
      env: environment(),
      stdio: [linuxScript ? "pipe" : "ignore", "pipe", "pipe"],
    },
  );
  live.add(child);
  return child;
};

/** Starts a command on a pseudo-terminal 100 columns wide and 30 rows high. */
export const startPty = (argv: readonly string[]): Pty => {
  const child = launch(argv);
  const { stderr, stdin, stdout } = child;
  assert.ok(stderr && stdout);
  const chunks: string[] = [];
  const output = () => chunks.join("");
  [stdout, stderr].forEach((stream) =>
    stream.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8"))),
  );
  const until = async (marker: string, from = 0): Promise<void> => {
    if (output().includes(marker, from)) return;
    const signal = AbortSignal.timeout(HANG_GUARD_MS);
    await once(stdout, "data", { signal }).catch((error: unknown) => {
      throw new Error(`Did not see ${marker}: ${output()}`, { cause: error });
    });
    return until(marker, from);
  };
  return {
    exited: new Promise((resolve) => child.once("close", resolve)),
    output,
    pid: () => Number(new RegExp(`${PID_MARK}(\\d+)`, "u").exec(output())?.[1]),
    type: (input) => {
      assert.ok(stdin, "BSD script reads /dev/null, so nothing can type");
      stdin.write(input);
    },
    until,
  };
};
