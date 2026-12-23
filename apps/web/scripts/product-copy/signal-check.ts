/**
 * TEST INFRASTRUCTURE. Checks that an e2e run a signal ends leaves no process
 * behind. It starts one short spec, sends SIGTERM to the Playwright runner by
 * its PID once the run's Next server, Node and stand-in Codex run, then lists
 * every process of the run that outlived it. With survivors it stops them and
 * exits 1; it stops a run that never got that far the same way, and
 * fails. Build first: `pnpm build` here and `pnpm --filter "@maiaos/node..."
 * build`. Run: `pnpm --filter @maiaos/web test:e2e:signal`.
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import process from "node:process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SPEC = "e2e/shell/app/about.spec.ts";
const READY_TIMEOUT_MS = 300_000;
const SETTLE_TIMEOUT_MS = 20_000;

type Row = {
  readonly command: string;
  readonly pid: number;
  readonly ppid: number;
};

const ROW = /^\s*(\d+)\s+(\d+)\s+(.*)$/u;

const processTable = (): readonly Row[] =>
  execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const [, pid, ppid, command] = ROW.exec(line) ?? [];
      return pid === undefined || ppid === undefined || command === undefined
        ? []
        : [{ command, pid: Number(pid), ppid: Number(ppid) }];
    });

const descendantsOf = (root: number, rows: readonly Row[]): readonly Row[] =>
  rows
    .filter(({ ppid }) => ppid === root)
    .flatMap((child) => [child, ...descendantsOf(child.pid, rows)]);

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The run is up once its Next server, its Node and a Codex under that Node all run. */
const isUp = (run: readonly Row[]): boolean => {
  const node = run.find(({ command }) => command.includes("maia-node.mjs"));
  return (
    node !== undefined &&
    // Next renames its process once it starts.
    run.some(({ command }) => command.startsWith("next-server")) &&
    run.some(
      ({ command, ppid }) => ppid === node.pid && command.includes("codex"),
    )
  );
};

/** Asks `done` every half second until it holds or the time is up. */
const waitUntil = async (
  done: () => boolean,
  timeoutMs: number,
): Promise<boolean> => {
  if (done()) return true;
  if (timeoutMs <= 0) return false;
  await pause(500);
  return waitUntil(done, timeoutMs - 500);
};

const appRoot = fileURLToPath(new URL("../..", import.meta.url));
const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const runner = spawn(
  process.execPath,
  [cli, "test", SPEC, "--project=desktop", "--workers=1"],
  { cwd: appRoot, stdio: ["ignore", "inherit", "inherit"] },
);
const runnerPid = runner.pid ?? 0;
const ended = once(runner, "exit");
// Every process the run started, as each read of the table finds it.
const seen = new Map<number, Row>();
const up = await waitUntil(() => {
  const rows = descendantsOf(runnerPid, processTable());
  rows.forEach((row) => seen.set(row.pid, row));
  return isUp(rows);
}, READY_TIMEOUT_MS);
const run = [...seen.values()].filter(({ pid }) => isAlive(pid));
process.stdout.write(`The run, under runner ${String(runnerPid)}:\n`);
run.forEach(({ command, pid }) => {
  process.stdout.write(`  ${String(pid)} ${command.slice(0, 120)}\n`);
});
if (runner.exitCode === null && runner.signalCode === null)
  process.kill(runnerPid, "SIGTERM");
await ended;
await waitUntil(() => run.every(({ pid }) => !isAlive(pid)), SETTLE_TIMEOUT_MS);
const survivors = run.filter(({ pid }) => isAlive(pid));
if (!up) {
  process.stdout.write(
    "The run's Next server, Node and Codex did not all start.\n",
  );
  process.exitCode = 1;
}
if (survivors.length === 0) {
  process.stdout.write("SIGTERM to the runner left no process of the run.\n");
} else {
  process.stdout.write(
    `${String(survivors.length)} process(es) outlived the runner:\n`,
  );
  survivors.forEach(({ command, pid }) => {
    process.stdout.write(`  ${String(pid)} ${command.slice(0, 120)}\n`);
    process.kill(pid, "SIGTERM");
  });
  process.exitCode = 1;
}
