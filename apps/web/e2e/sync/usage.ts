/**
 * TEST INFRASTRUCTURE. What macOS processes used so far, as `top` reports
 * it: CPU seconds and idle wakeups. The SYNC-HIDDEN harness samples the
 * Desktop app and the WebKit helpers that started with it, before and after
 * a window in which nothing changes.
 */
import { execFileSync } from "node:child_process";

/** What a set of processes used so far: CPU seconds and idle wakeups, summed. */
export type Usage = {
  readonly cpuSeconds: number;
  readonly idleWakeups: number;
};

/** The WebKit helper processes that run now (content, networking, GPU). */
export const webKitPids = (): ReadonlySet<number> =>
  new Set(
    execFileSync("ps", ["-axo", "pid=,comm="])
      .toString()
      .split("\n")
      .filter((line) => line.includes("com.apple.WebKit"))
      .map((line) => Number.parseInt(line, 10)),
  );

/** CPU seconds from `top`'s TIME: `mm:ss.cc` or `h:mm:ss`. */
const secondsOf = (time: string) =>
  time
    .split(":")
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0);

/** The CPU seconds and idle wakeups `pids` used so far, from one `top` sample. */
export const usageOf = (pids: readonly number[]): Usage => {
  const rows = execFileSync("top", [
    "-l",
    "1",
    "-stats",
    "pid,idlew,time",
    ...pids.flatMap((pid) => ["-pid", String(pid)]),
  ])
    .toString()
    .split("\n")
    .map((line) => line.trim().split(/\s+/u))
    .filter(([pid]) => pids.includes(Number(pid)));
  return {
    cpuSeconds: rows.reduce((sum, row) => sum + secondsOf(row[2] ?? "0"), 0),
    idleWakeups: rows.reduce((sum, row) => sum + Number(row[1] ?? 0), 0),
  };
};
