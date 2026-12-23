/**
 * TEST INFRASTRUCTURE. The CLI's memory run: against a seeded test Node, the
 * built CLI's long-running commands run side by side (the dashboard under a
 * pseudo-terminal, `session attach`, `session wait` and `session turn
 * wait`), first idle for `--minutes`, then for as long again with a turn sent
 * to the followed Session every 30 seconds. The run samples each command's
 * resident memory and CPU time every 30 seconds. A leak is resident memory
 * that keeps rising while the commands do the same work.
 *
 *   node apps/web/e2e/memory/cli.ts [--minutes 10] [--out run.json]
 */
import { type ChildProcess, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { idOf, seedNode } from "../seed/seed.ts";
import { runTurn } from "../seed/seed-sessions.ts";
import { startNode, type TestNode } from "../stack/node.ts";

import {
  argvOf,
  descendantsOf,
  loadNow,
  NOISY_LOAD,
  sampleProcess,
} from "./proc.ts";

const argument = (name: string, fallback: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
};

const MINUTES = Number(argument("--minutes", "10"));
const OUT = argument("--out", "");
const SAMPLE_EVERY_MS = 30_000;
const TURN_EVERY_MS = 30_000;

const CLI_BIN = fileURLToPath(
  new URL("../../../cli/dist/bin/maia.mjs", import.meta.url),
);

type CommandSample =
  "exited" | { readonly cpuSeconds: number; readonly rssMiB: number };

type Row = {
  readonly commands: Readonly<Record<string, CommandSample>>;
  readonly load: number;
  readonly phase: "events" | "idle";
  readonly seconds: number;
};

const round = (value: number) => Math.round(value * 10) / 10;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The terminal the dashboard draws on, under `script`. */
const TERMINAL = {
  ["COLUMNS"]: "160",
  ["LINES"]: "48",
  ["TERM"]: "xterm-256color",
};

/** Starts one CLI command; the dashboard runs under a pseudo-terminal. */
const startCli = (
  node: TestNode,
  arguments_: readonly string[],
  terminal = false,
): ChildProcess => {
  const argv = [CLI_BIN, "--profile", "web-e2e", ...arguments_];
  if (!terminal)
    return spawn(process.execPath, argv, {
      cwd: node.root,
      env: node.environment,
      stdio: "ignore",
    });
  const line = [process.execPath, ...argv].map((part) => `'${part}'`).join(" ");
  return spawn("script", ["-qfec", line, "/dev/null"], {
    cwd: node.root,
    env: { ...node.environment, ...TERMINAL },
    stdio: ["pipe", "ignore", "ignore"],
  });
};

/** Starts the long-running commands: they follow `followed` and wait on `asking`'s open turn. */
const startCommands = async (
  node: TestNode,
  followed: string,
  asking: string,
) => {
  const { activeTurn } = await node.client.listTurnQueue(
    { sessionId: asking },
    { messageId: "memory_turn_queue" },
  );
  const until = ["--timeout", "60m"];
  const wait = ["session", "wait", followed, "--until", "stopped", ...until];
  const commands = new Map<string, ChildProcess>([
    ["attach", startCli(node, ["session", "attach", followed])],
    ["dashboard", startCli(node, ["dashboard"], true)],
    ["wait", startCli(node, wait)],
  ]);
  if (activeTurn !== undefined)
    commands.set(
      "turnWait",
      startCli(node, ["session", "turn", "wait", activeTurn.id, ...until]),
    );
  return commands;
};

/**
 * The process that does the work. Under `script`, a shell runs the CLI, and
 * its command line names the CLI too: the CLI is the process whose script
 * argument is the CLI's file.
 */
const pidOf = (name: string, child: ChildProcess) => {
  if (name !== "dashboard" || child.pid === undefined) return child.pid;
  return descendantsOf([child.pid]).find(
    (pid) => argvOf(pid)[1]?.endsWith("maia.mjs") ?? false,
  );
};

const sampleOf = (name: string, child: ChildProcess): CommandSample => {
  const measured = sampleProcess(pidOf(name, child) ?? 0);
  if (measured === undefined) return "exited";
  return {
    cpuSeconds: measured.cpuSeconds,
    rssMiB: round(measured.rssKiB / 1024),
  };
};

type Run = {
  readonly commands: ReadonlyMap<string, ChildProcess>;
  /** The Session the commands follow and the run sends turns to. */
  readonly followed: string;
  readonly node: TestNode;
  readonly rows: Row[];
  readonly started: number;
  /** A signal sets it, so the phases stop sending and sampling, and the run still stops its Node and commands. */
  readonly stopped: { now: boolean };
};

const sample = (run: Run, phase: Row["phase"]) => {
  const row = {
    commands: Object.fromEntries(
      [...run.commands].map(([name, child]) => [name, sampleOf(name, child)]),
    ),
    load: round(loadNow()),
    phase,
    seconds: Math.round((Date.now() - run.started) / 1000),
  };
  run.rows.push(row);
  console.info(JSON.stringify(row));
};

/** Samples every 30 seconds until `until`, with nothing sent to the Node. */
const idle = async (run: Run, until: number): Promise<void> => {
  if (Date.now() >= until || run.stopped.now) return;
  await pause(SAMPLE_EVERY_MS);
  sample(run, "idle");
  return idle(run, until);
};

/** Sends one turn to the followed Session every 30 seconds until `until`; returns the turns sent. */
const events = async (run: Run, until: number, turns = 0): Promise<number> => {
  if (Date.now() >= until || run.stopped.now) return turns;
  const next = Date.now() + TURN_EVERY_MS;
  const turn = String(turns + 1);
  await runTurn(
    { client: run.node.client, id: run.followed, key: `memory_${turn}` },
    `Memory run turn ${turn}`,
  );
  await pause(Math.max(0, next - Date.now()));
  sample(run, "events");
  return events(run, until, turns + 1);
};

/** Stops the commands, the ones that ignore SIGTERM after a second. */
const stopCommands = async (commands: ReadonlyMap<string, ChildProcess>) => {
  commands.forEach((child) => child.kill("SIGTERM"));
  await pause(1000);
  commands.forEach((child) => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
};

const measure = async (run: Run) => {
  await pause(5000);
  sample(run, "idle");
  await idle(run, Date.now() + MINUTES * 60_000);
  const turns = await events(run, Date.now() + MINUTES * 60_000);
  const noisy = run.rows.some(({ load }) => load > NOISY_LOAD);
  const report = { minutes: MINUTES, noisy, rows: run.rows, turns };
  if (OUT !== "")
    await writeFile(OUT, `${JSON.stringify(report, undefined, 2)}\n`);
};

const stopped = { now: false };
(["SIGINT", "SIGTERM"] as const).forEach((signal) =>
  process.once(signal, () => {
    stopped.now = true;
  }),
);
const node = await startNode("https://127.0.0.1:9", {
  codexDriver: CODEX_DRIVER_SOURCE,
});
const opened: { commands?: Map<string, ChildProcess> } = {};
try {
  const seeded = await seedNode(node, { codex: true });
  const followed = idOf(seeded, "main");
  opened.commands = await startCommands(
    node,
    followed,
    idOf(seeded, "question"),
  );
  const run = {
    commands: opened.commands,
    followed,
    node,
    rows: [],
    started: Date.now(),
    stopped,
  };
  await measure(run);
} finally {
  if (opened.commands !== undefined) await stopCommands(opened.commands);
  await node.stop();
}
