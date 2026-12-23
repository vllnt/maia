import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  fieldOf,
  markedProcesses,
  markerVariable,
  readUsage,
  statNanoseconds,
  toolProcesses,
  usageMeter,
} from "./usage.mjs";

/**
 * A fake /proc entry: an executable link, an environment, run times per
 * thread, PSS and bytes written.
 * @param {string} root
 * @param {Readonly<{ environ: ReadonlyArray<string>; exe: string; pid: number; pssKib: number; runtimes: ReadonlyArray<number>; ticks?: number; writeBytes: number }>} process
 */
const writeProcess = (
  root,
  { environ, exe, pid, pssKib, runtimes, ticks = 0, writeBytes },
) => {
  const directory = join(root, String(pid));
  mkdirSync(directory, { recursive: true });
  symlinkSync(exe, join(directory, "exe"));
  writeFileSync(join(directory, "environ"), `${environ.join("\0")}\0`);
  writeFileSync(
    join(directory, "smaps_rollup"),
    `Rss: 9000 kB\nPss: ${String(pssKib)} kB\n`,
  );
  writeFileSync(
    join(directory, "io"),
    `rchar: 1\nwrite_bytes: ${String(writeBytes)}\n`,
  );
  writeFileSync(
    join(directory, "stat"),
    `${String(pid)} (a b) S ${"0 ".repeat(10)}${String(ticks)} 0 0 0\n`,
  );
  runtimes.forEach((runtime, index) => {
    const task = join(directory, "task", String(pid + index));
    mkdirSync(task, { recursive: true });
    writeFileSync(join(task, "schedstat"), `${String(runtime)} 0 0\n`);
  });
};

/** @param {(root: string) => void} body */
const withProc = (body) => {
  const root = mkdtempSync(join(tmpdir(), "maia-proc-"));
  try {
    body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const marker = `${markerVariable}=run1-a`;

void test("reads numbers from /proc key-value files and stat lines", () => {
  assert.equal(fieldOf("Rss: 10 kB\nPss: 42 kB\n", "Pss"), 42);
  assert.equal(fieldOf("write_bytes: 4096\n", "write_bytes"), 4096);
  assert.equal(fieldOf("Rss: 10 kB\n", "Pss"), undefined);
  // The command name may hold spaces and parentheses; the fields after it count.
  const stat = `7 (a) b) S ${"0 ".repeat(10)}150 50 0`;
  assert.equal(statNanoseconds(stat), 200 * 10_000_000);
});

void test("sums every thread's run time and refuses a kernel without Pss", () => {
  withProc((root) => {
    writeProcess(root, {
      environ: [marker],
      exe: "/bin/tool",
      pid: 10,
      pssKib: 2,
      runtimes: [5, 7],
      writeBytes: 3,
    });
    assert.deepEqual(readUsage(10, root), {
      cpuNanoseconds: 12,
      pssBytes: 2048,
      writeBytes: 3,
    });
    assert.equal(readUsage(11, root), undefined);
    writeFileSync(join(root, "10", "smaps_rollup"), "Rss: 1 kB\n");
    assert.throws(() => readUsage(10, root), /too old/u);
  });
});

void test("counts only the tool's executables that carry the run's marker", () => {
  withProc((root) => {
    const other = `${markerVariable}=run2-b`;
    [
      { environ: [marker], exe: "/bin/tool", pid: 20 },
      { environ: [marker], exe: "/bin/sh", pid: 21 },
      { environ: [other], exe: "/bin/tool", pid: 22 },
      { environ: ["HOME=/"], exe: "/bin/tool", pid: 23 },
    ].forEach((entry) => {
      writeProcess(root, { ...entry, pssKib: 1, runtimes: [1], writeBytes: 0 });
    });
    const selection = { executables: ["/bin/tool"], marker: "run1-a" };
    assert.deepEqual(toolProcesses(selection, root), [20]);
    assert.deepEqual([...markedProcesses("run1-", root)].sort(), [20, 21]);
  });
});

void test("measures a window: CPU and writes as deltas, memory as the peak", () => {
  withProc((root) => {
    const tool = {
      environ: [marker],
      exe: "/bin/tool",
      pid: 30,
      pssKib: 4,
      runtimes: [1_000_000],
      writeBytes: 100,
    };
    writeProcess(root, tool);
    const meter = usageMeter(
      { executables: ["/bin/tool"], marker: "run1-a" },
      root,
    );
    writeFileSync(join(root, "30", "smaps_rollup"), "Pss: 10 kB\n");
    meter.sample();
    writeFileSync(join(root, "30", "smaps_rollup"), "Pss: 6 kB\n");
    writeFileSync(join(root, "30", "task", "30", "schedstat"), "4000000 0 0\n");
    writeFileSync(join(root, "30", "io"), "write_bytes: 612\n");
    assert.deepEqual(meter.finish(), {
      ["terminal.cpu.ms"]: 3,
      ["terminal.disk.bytes"]: 512,
      ["terminal.memory.bytes"]: 10_240,
    });
    rmSync(join(root, "30"), { recursive: true });
    assert.throws(() => meter.finish(), /No process of the tool/u);
  });
});

void test("a thread that exits between two reads does not lower the CPU delta", () => {
  withProc((root) => {
    const thread = 30_000_000;
    const tool = {
      environ: [marker],
      exe: "/bin/tool",
      pid: 40,
      pssKib: 4,
      runtimes: [thread, thread],
      ticks: 6,
      writeBytes: 0,
    };
    writeProcess(root, tool);
    const meter = usageMeter(
      { executables: ["/bin/tool"], marker: "run1-a" },
      root,
    );
    // The second thread exits: schedstat loses its 30 ms, stat keeps them.
    rmSync(join(root, "40", "task", "41"), { recursive: true });
    assert.equal(meter.finish()["terminal.cpu.ms"], 0);
    writeFileSync(
      join(root, "40", "stat"),
      `40 (a b) S ${"0 ".repeat(10)}8 0 0 0\n`,
    );
    assert.equal(meter.finish()["terminal.cpu.ms"], 20);
  });
});
