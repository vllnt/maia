import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

// Far above the 64 KiB a pipe holds, so most of the output waits in a queue
// when the command ends.
const OUTPUT_BYTES = 8 * 1024 * 1024;
const HANG_GUARD_MS = 15_000;

const fixture = { command: "", root: "" };
const children = new Set<ChildProcess>();

beforeAll(async () => {
  fixture.root = await mkdtemp(join(tmpdir(), "maia-exit-"));
  fixture.command = join(fixture.root, "command.mjs");
  await build({
    bundle: true,
    entryPoints: [
      fileURLToPath(new URL("testing/command.ts", import.meta.url)),
    ],
    format: "esm",
    logLevel: "silent",
    outfile: fixture.command,
    platform: "node",
    target: "node24",
  });
});

afterEach(() => {
  // A command that swallows SIGTERM needs SIGKILL.
  children.forEach((child) => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  });
  children.clear();
});

afterAll(async () => {
  await rm(fixture.root, { force: true, recursive: true });
});

/** The signal that ended the command, or else its exit code. */
const exitWithinGuard = (
  child: ChildProcess,
): Promise<NodeJS.Signals | null | number> =>
  new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      reject(new Error("The command did not exit."));
    }, HANG_GUARD_MS);
    child.once("exit", (code, signal) => {
      clearTimeout(deadline);
      resolve(signal ?? code);
    });
  });

/** Starts the command; nothing reads its stdout until the test asks. */
const run = (mode: string, stdoutBytes = 0, stderrBytes = 0) => {
  const child = spawn(process.execPath, [
    fixture.command,
    mode,
    String(stdoutBytes),
    String(stderrBytes),
  ]);
  children.add(child);
  return { child, exited: exitWithinGuard(child) };
};

const readAll = (stream: null | Readable): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream?.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    stream?.once("end", () => {
      resolve(Buffer.concat(chunks));
    });
    stream?.once("error", reject);
  });

const stderrMark = (child: ChildProcess, mark: string): Promise<void> =>
  new Promise((resolve, reject) => {
    let text = "";
    const inspect = (chunk: Buffer) => {
      text += chunk.toString("utf8");
      if (!text.includes(`${mark}\n`)) return;
      child.stderr?.off("data", inspect);
      resolve();
    };
    child.stderr?.on("data", inspect);
    child.once("exit", () => {
      reject(new Error(`The command exited before ${mark}: ${text}`));
    });
  });

const expectDocument = (output: Buffer, bytes: number) => {
  const [line = ""] = output.toString("utf8").split("\n");
  const document = JSON.parse(line) as { readonly padding: string };
  expect(document.padding).toHaveLength(bytes);
};

describe("maia-node exit path", () => {
  it.each([
    { code: 3, mode: "fail", signal: "SIGTERM" },
    { code: 3, mode: "fail-async", signal: "SIGINT" },
    { code: 0, mode: "succeed", signal: "SIGTERM" },
  ] as const)(
    "delivers all output and code $code of a command that ends with $mode, despite $signal during the drain",
    async ({ code, mode, signal }) => {
      const { child, exited } = run(mode, OUTPUT_BYTES);
      await stderrMark(child, "ended");
      child.kill(signal);
      const stdout = readAll(child.stdout);

      expect(await exited).toBe(code);
      expectDocument(await stdout, OUTPUT_BYTES);
    },
    HANG_GUARD_MS * 2,
  );

  it(
    "keeps exit 0 and all output when a second signal arrives during an interrupt drain",
    async () => {
      const { child, exited } = run("serve", OUTPUT_BYTES);
      await stderrMark(child, "serving");
      child.kill("SIGTERM");
      await stderrMark(child, "interrupted");
      child.kill("SIGINT");
      const stdout = readAll(child.stdout);

      expect(await exited).toBe(0);
      expectDocument(await stdout, OUTPUT_BYTES);
    },
    HANG_GUARD_MS * 2,
  );

  it(
    "exits with the command's code once the output deadline passes for readers that never read",
    async () => {
      const started = performance.now();
      const { exited } = run("fail", OUTPUT_BYTES, OUTPUT_BYTES);

      expect(await exited).toBe(3);
      expect(performance.now() - started).toBeGreaterThanOrEqual(5000);
    },
    HANG_GUARD_MS * 2,
  );

  it.each(["command", "drain"])(
    "keeps the command's code and all of stderr when the stdout reader closes during the %s",
    async (phase) => {
      const { child, exited } = run("fail", OUTPUT_BYTES, OUTPUT_BYTES);
      const stderr = readAll(child.stderr);
      if (phase === "drain") await stderrMark(child, "ended");
      child.stdout?.destroy();

      expect(await exited).toBe(3);
      expectDocument(await stderr, OUTPUT_BYTES);
    },
    HANG_GUARD_MS * 2,
  );

  it(
    "stops on SIGTERM after a successful command that leaves a handle open",
    async () => {
      const { child, exited } = run("succeed");
      // Node drops a signal that arrives as its last listener goes.
      await stderrMark(child, "released");
      child.kill("SIGTERM");

      expect(await exited).toBe("SIGTERM");
    },
    HANG_GUARD_MS * 2,
  );
});
