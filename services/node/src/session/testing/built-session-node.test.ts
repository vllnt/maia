import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { useTestChildren } from "./built-session-children.js";
import {
  buildTurnSourceCandidateTestCli,
  BUILT_SESSION_MAX_OUTPUT_BYTES,
  type BuiltSessionPipeCapture,
  captureBuiltSessionPipe,
  runBuiltSessionCli,
  utf8ValidPrefixLength,
  waitForBuiltSessionReadiness,
} from "./built-session-node.js";

const EURO = "€";
const EURO_BYTES = Buffer.from(EURO, "utf8");

const children = useTestChildren();

const expectBoundedCapture = (result: BuiltSessionPipeCapture): void => {
  expect(result.byteLength).toBeLessThanOrEqual(BUILT_SESSION_MAX_OUTPUT_BYTES);
  expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(
    BUILT_SESSION_MAX_OUTPUT_BYTES,
  );
};

const captureWritten = (payload: Buffer): BuiltSessionPipeCapture => {
  const stream = new PassThrough();
  const capture = captureBuiltSessionPipe(stream);
  stream.write(payload);
  stream.end();
  return capture();
};

describe("built session pipe capture", () => {
  it("caps ASCII capture at the raw UTF-8 byte bound", () => {
    const result = captureWritten(
      Buffer.alloc(BUILT_SESSION_MAX_OUTPUT_BYTES + 4096, 0x78),
    );
    expectBoundedCapture(result);
    expect(result.byteLength).toBe(BUILT_SESSION_MAX_OUTPUT_BYTES);
    expect(result.text).toBe("x".repeat(BUILT_SESSION_MAX_OUTPUT_BYTES));
  });

  it("caps complete multibyte capture by raw and returned UTF-8 bytes", () => {
    const result = captureWritten(Buffer.from(EURO.repeat(30_000), "utf8"));
    expectBoundedCapture(result);
    expect(result.byteLength).toBe(BUILT_SESSION_MAX_OUTPUT_BYTES);
  });

  it("reassembles a character split across chunks and still honors both bounds", () => {
    const stream = new PassThrough();
    const capture = captureBuiltSessionPipe(stream);
    stream.write(EURO_BYTES.subarray(0, 2));
    stream.write(EURO_BYTES.subarray(2));
    stream.write(Buffer.alloc(BUILT_SESSION_MAX_OUTPUT_BYTES, 0x79));
    stream.end();
    const result = capture();
    expectBoundedCapture(result);
    expect(result.text.startsWith(EURO)).toBe(true);
  });

  it("drops an incomplete 1-byte leftover at the cap", () => {
    const result = captureWritten(
      Buffer.concat([
        Buffer.alloc(BUILT_SESSION_MAX_OUTPUT_BYTES - 1, 97),
        Buffer.from([226]),
      ]),
    );
    expectBoundedCapture(result);
    expect(result.text.endsWith("a")).toBe(true);
  });

  it("drops incomplete 2-byte, 3-byte, and 4-byte suffixes at the cap", () => {
    const prefixes = [
      Buffer.from([195]),
      Buffer.from([226, 130]),
      Buffer.from([240, 159, 152]),
    ];
    prefixes.forEach((suffix) => {
      const result = captureWritten(
        Buffer.concat([
          Buffer.alloc(
            BUILT_SESSION_MAX_OUTPUT_BYTES - suffix.byteLength,
            0x61,
          ),
          suffix,
        ]),
      );
      expectBoundedCapture(result);
    });
  });

  it("keeps returned UTF-8 at or under the cap for invalid bytes", () => {
    const result = captureWritten(
      Buffer.alloc(BUILT_SESSION_MAX_OUTPUT_BYTES, 255),
    );
    expectBoundedCapture(result);
  });

  it("returns a non-negative valid UTF-8 prefix for malformed sequences", () => {
    const cases = [
      ["80", 0],
      ["8080", 0],
      ["c080", 0],
      ["e08080", 0],
      ["f5808080", 0],
      ["6180", 1],
      ["e228a1", 0],
    ] as const;
    cases.forEach(([hex, prefix]) => {
      expect(utf8ValidPrefixLength(Buffer.from(hex, "hex"))).toBe(prefix);
    });
  });
});

describe("built session test CLI", () => {
  it(
    "builds a CLI that reaches turn routing without a listening node",
    { timeout: 20_000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "maia-turn-test-cli-"));
      const cliBinPath = join(root, "maia-turn-test.mjs");
      try {
        await buildTurnSourceCandidateTestCli(cliBinPath);
        const output = await runBuiltSessionCli(
          {
            child: {
              exitCode: 0,
              signalCode: undefined,
            } as unknown as ChildProcess,
            cliBinPath,
            nodeBinPath: cliBinPath,
            readStderr: () => "",
            root,
            runtimeDirectory: root,
          },
          ["session", "turn", "show", "turn_unreached", "--json"],
        );
        const diagnostic = `${output.stdout}\n${output.stderr}`;
        expect(diagnostic).not.toContain("command_not_implemented");
        expect(diagnostic).not.toContain(
          "Turn operations are not release-enabled by this Maia CLI.",
        );
        expect(diagnostic).toMatch(/unavailable|transport|connect/i);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );
});

describe("built session readiness observation", () => {
  it("rejects an already-exited child without leaving readiness listeners", async () => {
    const child = spawn(process.execPath, ["-e", "process.exit(7)"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.add(child);
    await new Promise<void>((resolve) => {
      child.once("exit", () => {
        resolve();
      });
    });
    const readStdout = captureBuiltSessionPipe(child.stdout);
    const readStderr = captureBuiltSessionPipe(child.stderr);
    await expect(
      waitForBuiltSessionReadiness({
        child,
        deadlineMilliseconds: 200,
        readStderr: () => readStderr().text,
        readStdout: () => readStdout().text,
      }),
    ).rejects.toThrow(/maia-node exited 7/);
    expect(child.stdout?.listenerCount("data")).toBe(1);
    expect(child.listenerCount("exit")).toBe(0);
  });

  it("removes readiness listeners after a deadline", async () => {
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    children.add(child);
    const readStdout = captureBuiltSessionPipe(child.stdout);
    const readStderr = captureBuiltSessionPipe(child.stderr);
    await expect(
      waitForBuiltSessionReadiness({
        child,
        deadlineMilliseconds: 50,
        readStderr: () => readStderr().text,
        readStdout: () => readStdout().text,
      }),
    ).rejects.toThrow(/exceeded its deadline/);
    expect(child.stdout?.listenerCount("data")).toBe(1);
    expect(child.listenerCount("exit")).toBe(0);
  });

  it("rejects a spawn ENOENT immediately and removes readiness listeners", async () => {
    const child = spawn("/no/such/maia-built-session-node", [], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.add(child);
    const readStdout = captureBuiltSessionPipe(child.stdout);
    const readStderr = captureBuiltSessionPipe(child.stderr);
    await expect(
      waitForBuiltSessionReadiness({
        child,
        deadlineMilliseconds: 500,
        readStderr: () => readStderr().text,
        readStdout: () => readStdout().text,
      }),
    ).rejects.toThrow(/spawn failed|enoent/i);
    expect(child.listenerCount("error")).toBe(0);
    expect(child.listenerCount("exit")).toBe(0);
  });
});
