/**
 * TEST INFRASTRUCTURE. What the memory runs read of a Linux process from
 * `/proc`: its resident memory and the CPU time it used, and the processes
 * whose command line holds a marker (a browser's own profile folder).
 */
import { readdirSync, readFileSync } from "node:fs";
import { loadavg } from "node:os";

/** Clock ticks per second of `/proc/<pid>/stat` on Linux. */
const TICKS_PER_SECOND = 100;

/** A process at one moment: resident memory in KiB and CPU seconds used so far. */
export type ProcessSample = {
  readonly cpuSeconds: number;
  readonly rssKiB: number;
};

/**
 * The fields of `/proc/<pid>/stat` after the command name, which sits in
 * parentheses and may hold spaces.
 */
const fieldsOf = (stat: string): string[] =>
  stat.slice(stat.lastIndexOf(")") + 2).split(" ");

const readOr = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** A process's resident memory and CPU time, or nothing once it ended. */
export const sampleProcess = (pid: number): ProcessSample | undefined => {
  const status = readOr(`/proc/${String(pid)}/status`);
  const stat = readOr(`/proc/${String(pid)}/stat`);
  if (status === undefined || stat === undefined) return undefined;
  const rss = /^VmRSS:\s+(\d+) kB$/mu.exec(status)?.[1];
  const fields = fieldsOf(stat);
  const userTicks = Number(fields[11] ?? 0);
  const systemTicks = Number(fields[12] ?? 0);
  return {
    cpuSeconds: (userTicks + systemTicks) / TICKS_PER_SECOND,
    rssKiB: Number(rss ?? 0),
  };
};

/** The sum over `pids`; a process that ended counts nothing. */
export const sampleProcesses = (pids: readonly number[]): ProcessSample =>
  pids
    .map((pid) => sampleProcess(pid))
    .reduce<ProcessSample>(
      (total, sample) => ({
        cpuSeconds: total.cpuSeconds + (sample?.cpuSeconds ?? 0),
        rssKiB: total.rssKiB + (sample?.rssKiB ?? 0),
      }),
      { cpuSeconds: 0, rssKiB: 0 },
    );

/** The running processes whose command line holds every one of `markers`. */
export const processesWith = (markers: readonly string[]): number[] =>
  readdirSync("/proc")
    .filter((name) => /^\d+$/u.test(name))
    .filter((name) => {
      const command = readOr(`/proc/${name}/cmdline`);
      return (
        command !== undefined &&
        markers.every((marker) => command.includes(marker))
      );
    })
    .map(Number);

const parentOf = (pid: string): number | undefined => {
  const stat = readOr(`/proc/${pid}/stat`);
  return stat === undefined ? undefined : Number(fieldsOf(stat)[1]);
};

/** Each running process's children, by parent. */
const childrenByParent = (): Map<number, number[]> =>
  readdirSync("/proc")
    .filter((name) => /^\d+$/u.test(name))
    .reduce((children, name) => {
      const parent = parentOf(name);
      if (parent !== undefined)
        children.set(parent, [...(children.get(parent) ?? []), Number(name)]);
      return children;
    }, new Map<number, number[]>());

/** Every process under `roots`, children and their children, the roots left out. */
export const descendantsOf = (roots: readonly number[]): number[] => {
  const children = childrenByParent();
  const under = (pid: number): number[] =>
    (children.get(pid) ?? []).flatMap((child) => [child, ...under(child)]);
  return roots.flatMap(under);
};

/** A process's arguments, its program first; none once it ended. */
export const argvOf = (pid: number): readonly string[] =>
  readOr(`/proc/${String(pid)}/cmdline`)?.split("\0") ?? [];

/** Whether a process's command line holds `marker`. */
export const runsWith = (pid: number, marker: string): boolean =>
  readOr(`/proc/${String(pid)}/cmdline`)?.includes(marker) ?? false;

/** The host's 1-minute load average; a run reports a sample above `NOISY_LOAD` as noisy. */
export const loadNow = (): number => loadavg()[0] ?? 0;

/** The load above which a measurement counts as noisy; repeat it when the host is quieter. */
export const NOISY_LOAD = 12;
