import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const OUTPUT_LIMIT = 1024 * 1024;
const OUTPUT_TAIL_LIMIT = 32 * 1024;
const STOP_GRACE_MS = 2000;

type ProcessStatus = "exited" | "failed" | "running" | "stopped";
type ProcessSnapshot = {
  readonly command: string;
  readonly cwd: string;
  readonly exitCode?: number;
  readonly id: string;
  readonly name: string;
  readonly output: string;
  readonly pid?: number;
  readonly startedAt: string;
  readonly status: ProcessStatus;
};
type ManagedProcess = {
  readonly child: ChildProcessWithoutNullStreams;
  readonly command: string;
  readonly cwd: string;
  exitCode?: number;
  readonly id: string;
  readonly name: string;
  output: string;
  readonly startedAt: string;
  status: ProcessStatus;
  timeout?: NodeJS.Timeout;
};

const boundedOutput = (current: string, chunk: Buffer): string => {
  const combined = current + chunk.toString("utf8");
  if (Buffer.byteLength(combined, "utf8") <= OUTPUT_LIMIT) return combined;
  return Buffer.from(combined, "utf8").subarray(-OUTPUT_LIMIT).toString("utf8");
};

const signalGroup = (processId: number | undefined, signal: NodeJS.Signals) => {
  if (processId === undefined) return;
  try {
    process.kill(-processId, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
};

const snapshot = (managed: ManagedProcess): ProcessSnapshot => ({
  command: managed.command,
  cwd: managed.cwd,
  ...(managed.exitCode === undefined ? {} : { exitCode: managed.exitCode }),
  id: managed.id,
  name: managed.name,
  output: Buffer.from(managed.output, "utf8")
    .subarray(-OUTPUT_TAIL_LIMIT)
    .toString("utf8"),
  ...(managed.child.pid === undefined ? {} : { pid: managed.child.pid }),
  startedAt: managed.startedAt,
  status: managed.status,
});

const settle = (
  managed: ManagedProcess,
  code: number | undefined,
  signal?: NodeJS.Signals,
): void => {
  if (managed.timeout !== undefined) clearTimeout(managed.timeout);
  managed.exitCode = code ?? (signal === undefined ? 1 : 128);
  if (managed.status === "running") {
    managed.status = code === 0 ? "exited" : "failed";
  }
};

const attach = (managed: ManagedProcess): void => {
  managed.child.stdout.on("data", (chunk: Buffer) => {
    managed.output = boundedOutput(managed.output, chunk);
  });
  managed.child.stderr.on("data", (chunk: Buffer) => {
    managed.output = boundedOutput(managed.output, chunk);
  });
  managed.child.stdin.on("error", (error) => {
    managed.output = boundedOutput(managed.output, Buffer.from(String(error)));
  });
  managed.child.once("error", (error) => {
    managed.output = boundedOutput(managed.output, Buffer.from(String(error)));
    settle(managed, 1);
  });
  managed.child.once("exit", (code, signal) => {
    settle(managed, code ?? undefined, signal ?? undefined);
  });
};

type StartInput = {
  readonly command: string;
  readonly cwd: string;
  readonly name?: string;
  readonly timeoutMs?: number;
};
const createManagedProcess = (
  input: StartInput,
  id: string,
): ManagedProcess => {
  const child = spawn("/bin/sh", ["-lc", input.command], {
    cwd: input.cwd,
    detached: true,
    env: { ...process.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  return {
    child,
    command: input.command,
    cwd: input.cwd,
    id,
    name: input.name?.trim() || id,
    output: "",
    startedAt: new Date().toISOString(),
    status: "running",
  };
};

const armTimeout = (managed: ManagedProcess, timeoutMs: number): void => {
  managed.timeout = setTimeout(() => {
    managed.status = "failed";
    signalGroup(managed.child.pid, "SIGTERM");
  }, timeoutMs);
  managed.timeout.unref();
};

export class SessionProcessManager {
  readonly #processes = new Map<string, ManagedProcess>();

  start(input: StartInput): ProcessSnapshot {
    if (process.platform === "win32") {
      throw new Error("Session process management requires a POSIX host.");
    }
    const id = `proc_${randomUUID().slice(0, 12)}`;
    const managed = createManagedProcess(input, id);
    attach(managed);
    if (input.timeoutMs !== undefined) armTimeout(managed, input.timeoutMs);
    this.#processes.set(id, managed);
    return snapshot(managed);
  }

  list(): readonly ProcessSnapshot[] {
    return [...this.#processes.values()].map(snapshot);
  }

  get(id: string): ProcessSnapshot {
    return snapshot(this.#require(id));
  }

  write(id: string, input: string, end: boolean): ProcessSnapshot {
    const managed = this.#requireRunning(id);
    const { stdin } = managed.child;
    if (!stdin.writable || stdin.destroyed) {
      throw new Error(
        "The managed process no longer accepts input: its input was ended or its pipe broke.",
      );
    }
    stdin.write(input);
    if (end) stdin.end();
    return snapshot(managed);
  }

  async stop(id: string): Promise<ProcessSnapshot> {
    const managed = this.#require(id);
    if (managed.status !== "running") return snapshot(managed);
    managed.status = "stopped";
    const exited = new Promise<void>((resolve) => {
      managed.child.once("exit", () => {
        resolve();
      });
    });
    signalGroup(managed.child.pid, "SIGTERM");
    await Promise.race([
      exited,
      new Promise<void>((resolve) => setTimeout(resolve, STOP_GRACE_MS)),
    ]);
    if (managed.child.exitCode === null)
      signalGroup(managed.child.pid, "SIGKILL");
    return snapshot(managed);
  }

  clear(id: string): void {
    const managed = this.#require(id);
    if (managed.status === "running") {
      throw new Error("Stop a running process before clearing it.");
    }
    this.#processes.delete(id);
  }

  async shutdown(): Promise<void> {
    const running = [...this.#processes.values()].filter(
      ({ status }) => status === "running",
    );
    await Promise.all(running.map(async ({ id }) => this.stop(id)));
    this.#processes.clear();
  }

  #require(id: string): ManagedProcess {
    const managed = this.#processes.get(id);
    if (managed === undefined)
      throw new Error("The managed process does not exist.");
    return managed;
  }

  #requireRunning(id: string): ManagedProcess {
    const managed = this.#require(id);
    if (managed.status !== "running") {
      throw new Error("The managed process is not running.");
    }
    return managed;
  }
}
