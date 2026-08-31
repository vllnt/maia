import { type ChildProcess, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import { inspectBuiltSessionStrongProvider } from "./built-session-execution-policy.js";
import {
  assertUnqualifiedBuiltSessionStart,
  buildTurnSourceCandidateTestCli,
  BUILT_SESSION_CLEANUP_DEADLINE_MS,
  BUILT_SESSION_MAX_OUTPUT_BYTES,
  type BuiltSessionPipeCapture,
  BuiltSessionTemporaryLifecycleFailure,
  builtSessionTestBudgetMs,
  captureBuiltSessionPipe,
  createOwnedBuiltSessionRoot,
  createOwnedBuiltSessionRuntime,
  createOwnedTurnTestBinariesDirectory,
  disposeFinishedOwnedBuiltSessionTemporaries,
  disposeTurnSourceCandidateTestExecutables,
  inspectOwnedBuiltSessionTemporary,
  listBuiltSessionTemporaryOccupants,
  listOwnedBuiltSessionTemporaries,
  redactBuiltSessionDiagnostic,
  releaseOwnedBuiltSessionTemporary,
  removeOwnedBuiltSessionTemporary,
  retainOwnedBuiltSessionTemporary,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
  trackOwnedBuiltSessionChild,
  utf8ValidPrefixLength,
  waitForBuiltSessionReadiness,
  withSessionTestDeadline,
} from "./built-session-node.js";

const EURO = "€";
const EURO_BYTES = Buffer.from(EURO, "utf8");

const children = new Set<ChildProcess>();

afterEach(async () => {
  await Promise.all(
    [...children].map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL");
      try {
        await withSessionTestDeadline(
          new Promise<void>((resolve) => {
            child.once("exit", () => {
              resolve();
            });
          }),
          BUILT_SESSION_CLEANUP_DEADLINE_MS,
          "test child exit",
        );
      } catch {
        return;
      }
    }),
  );
  children.clear();
});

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

describe("built session node authority", () => {
  it("rejects start before any helper or built node exists", async () => {
    const status = inspectBuiltSessionStrongProvider();
    expect(status.available).toBe(false);
    expect(status.name).toBe("linux-delegated-cgroup-v2");
    await assertUnqualifiedBuiltSessionStart();
    await expect(startBuiltSessionNode()).rejects.toBeInstanceOf(
      BuiltSessionAuthorityFailure,
    );
    await expect(
      startBuiltSessionNode({ turnSourceCandidateTestEntries: false }),
    ).rejects.toMatchObject({
      helpersCreated: 0,
      reason: "platform_unsupported",
      targetsCreated: 0,
    });
  });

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
            sessionAuthorityId: "session_unused",
            turnSourceCandidateStarted: true,
          },
          ["turn", "show", "turn_unreached", "--json"],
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

  it("rejects CLI execution before a target exists and does not fence an unused root", async () => {
    const unused = "/tmp/maia-unused-built-session-root";
    await expect(
      runBuiltSessionCli(
        {
          child: {
            exitCode: 0,
            signalCode: undefined,
          } as unknown as ChildProcess,
          cliBinPath: unused,
          nodeBinPath: unused,
          readStderr: () => "",
          root: unused,
          runtimeDirectory: unused,
          sessionAuthorityId: "session_unused",
        },
        ["status"],
      ),
    ).rejects.toThrow(/platform_unsupported/);
  });

  it("redacts quoted JSON, headers, passwords, and causes from diagnostics", () => {
    const jsonSecret = "json-secret-token";
    const password = "hunter2-password";
    const bearer = "bearer-secret-value";
    const multiline = "multiline-secret-value";
    expect(
      redactBuiltSessionDiagnostic(`{"token":"${jsonSecret}"}`),
    ).not.toContain(jsonSecret);
    expect(
      redactBuiltSessionDiagnostic(`{"TOKEN":"${jsonSecret}"}`),
    ).not.toContain(jsonSecret);
    expect(
      redactBuiltSessionDiagnostic(`Authorization: Bearer ${bearer}`),
    ).not.toContain(bearer);
    expect(redactBuiltSessionDiagnostic(`password=${password}`)).not.toContain(
      password,
    );
    expect(
      redactBuiltSessionDiagnostic(`password:\n  ${multiline}`),
    ).not.toContain(multiline);
    const caused = new Error(`token=${jsonSecret}`);
    caused.cause = { authorization: `Bearer ${bearer}`, password };
    const rendered = redactBuiltSessionDiagnostic(
      `${caused.message}\ncause:\n${JSON.stringify(caused.cause)}`,
    );
    expect(rendered).not.toContain(jsonSecret);
    expect(rendered).not.toContain(password);
    expect(rendered).not.toContain(bearer);
    expect(rendered).toContain("[redacted]");
  });

  it("composes multi-call budgets above the Vitest default", () => {
    expect(
      builtSessionTestBudgetMs({
        cliCalls: 11,
        shutdowns: 3,
        startups: 3,
      }),
    ).toBeGreaterThan(5000);
  });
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

const expectRefusedCleanup = async (
  path: string,
  reason: BuiltSessionTemporaryLifecycleFailure["reason"],
): Promise<void> => {
  await expect(removeOwnedBuiltSessionTemporary(path)).rejects.toMatchObject({
    reason,
  });
};

describe("built session owned temp lifecycle", () => {
  afterAll(async () => {
    const owned = listOwnedBuiltSessionTemporaries();
    await disposeTurnSourceCandidateTestExecutables();
    await disposeFinishedOwnedBuiltSessionTemporaries();
    expect(
      listOwnedBuiltSessionTemporaries().filter((record) => !record.removed),
    ).toEqual([]);
    await Promise.all(
      owned.map(async (record) => {
        expect(inspectOwnedBuiltSessionTemporary(record.path)?.removed).toBe(
          true,
        );
        await expect(access(record.path)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }),
    );
  });

  it("removes only an owned session root and is idempotent", async () => {
    const root = await createOwnedBuiltSessionRoot();
    expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
      kind: "session-root",
      removed: false,
    });
    await removeOwnedBuiltSessionTemporary(root);
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    await removeOwnedBuiltSessionTemporary(root);
    expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
      removed: true,
    });
    expect(listBuiltSessionTemporaryOccupants(root)).toEqual([]);
  });

  it("refuses unknown, non-temp, and broad paths without deleting", async () => {
    const missing = join(tmpdir(), "m-s-not-owned-missing");
    await expectRefusedCleanup(missing, "not_owned");
    await expectRefusedCleanup(tmpdir(), "broad_path");
    await expectRefusedCleanup("/tmp/m-s-*", "broad_path");
    await expectRefusedCleanup(
      join(process.cwd(), "services/node/dist"),
      "non_temp",
    );
  });

  it("never deletes a pre-existing unowned m-s directory", async () => {
    const preexisting = await mkdtemp(join(tmpdir(), "m-s-"));
    try {
      await expectRefusedCleanup(preexisting, "not_owned");
      await access(preexisting);
    } finally {
      await rm(preexisting, { force: true, recursive: true });
    }
  });

  it("refuses cleanup when a retain is forgotten", async () => {
    const root = await createOwnedBuiltSessionRoot();
    try {
      await retainOwnedBuiltSessionTemporary(root);
      await expectRefusedCleanup(root, "in_use");
      await access(root);
      await releaseOwnedBuiltSessionTemporary(root);
      await removeOwnedBuiltSessionTemporary(root);
      await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    } catch (error) {
      const owned = inspectOwnedBuiltSessionTemporary(root);
      if (owned !== undefined && !owned.removed) {
        await releaseOwnedBuiltSessionTemporary(root).catch(() => {
          return;
        });
        await removeOwnedBuiltSessionTemporary(root).catch(() => {
          return;
        });
      }
      throw error;
    }
  });

  it("tracks children by resolved owned identity and refuses unknown paths", async () => {
    const root = await createOwnedBuiltSessionRoot();
    try {
      const child = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000);"],
        {
          cwd: root,
          stdio: "ignore",
        },
      );
      children.add(child);
      expect(() => {
        trackOwnedBuiltSessionChild(
          join(tmpdir(), "m-s-untracked-child"),
          child,
        );
      }).toThrow(/not owned/i);
      trackOwnedBuiltSessionChild(join(root, "."), child);
      expect(listBuiltSessionTemporaryOccupants(root).length).toBeGreaterThan(
        0,
      );
      await expectRefusedCleanup(root, "in_use");
      child.kill("SIGKILL");
      await withSessionTestDeadline(
        new Promise<void>((resolve) => {
          child.once("exit", () => {
            resolve();
          });
        }),
        BUILT_SESSION_CLEANUP_DEADLINE_MS,
        "owned temp occupant exit",
      );
      await removeOwnedBuiltSessionTemporary(root);
      await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    } catch (error) {
      const owned = inspectOwnedBuiltSessionTemporary(root);
      if (owned !== undefined && !owned.removed) {
        await rm(root, { force: true, recursive: true }).catch(() => {
          return;
        });
      }
      throw error;
    }
  });

  it("tombstones a successful remove and does not delete a later replacement", async () => {
    const root = await createOwnedBuiltSessionRoot();
    await removeOwnedBuiltSessionTemporary(root);
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    await mkdir(root);
    await removeOwnedBuiltSessionTemporary(root);
    await access(root);
    await rm(root, { force: true, recursive: true });
    expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
      removed: true,
    });
  });

  it(
    "auto-creates a short owned session root that can become ready",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 0,
        shutdowns: 1,
        startups: 1,
      }),
    },
    async () => {
      const node = await startBuiltSessionNode({
        turnSourceCandidateTestEntries: true,
      });
      try {
        expect(basename(node.root).startsWith("m-s-")).toBe(true);
        expect(inspectOwnedBuiltSessionTemporary(node.root)).toMatchObject({
          kind: "session-root",
          removed: false,
        });
        expect(await shutdownBuiltSessionNode(node)).toBe(0);
      } finally {
        await removeOwnedBuiltSessionTemporary(node.root);
      }
    },
  );

  it(
    "preserves the original start-failure for a long runtime root",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 0,
        shutdowns: 0,
        startups: 1,
      }),
    },
    async () => {
      const root = await createOwnedBuiltSessionRuntime();
      try {
        await expect(
          startBuiltSessionNode({
            root,
            turnSourceCandidateTestEntries: true,
          }),
        ).rejects.toThrow(/path_invalid|too long|exited/i);
        expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
          removed: false,
        });
        await access(root);
      } finally {
        const owned = inspectOwnedBuiltSessionTemporary(root);
        if (owned !== undefined && !owned.removed) {
          await removeOwnedBuiltSessionTemporary(root);
        }
      }
    },
  );

  it("refuses replaced and symlink identities and leaves the replacement", async () => {
    const root = await createOwnedBuiltSessionRoot();
    await rm(root, { force: true, recursive: true });
    await mkdir(root);
    await expectRefusedCleanup(root, "ambiguous");
    await access(root);
    await rm(root, { force: true, recursive: true });

    const original = await createOwnedBuiltSessionRoot();
    await rm(original, { force: true, recursive: true });
    const outside = await mkdtemp(
      join(tmpdir(), "maia-temp-lifecycle-outside-"),
    );
    try {
      await symlink(outside, original);
      await expectRefusedCleanup(original, "ambiguous");
      await access(outside);
    } finally {
      await rm(original, { force: true });
      await rm(outside, { force: true, recursive: true });
    }
  });

  it("keeps a session root across an idle gap and removes binaries only when idle", async () => {
    const root = await createOwnedBuiltSessionRoot();
    const binaries = await createOwnedTurnTestBinariesDirectory();
    await retainOwnedBuiltSessionTemporary(root);
    await expect(
      disposeFinishedOwnedBuiltSessionTemporaries(),
    ).rejects.toBeInstanceOf(BuiltSessionTemporaryLifecycleFailure);
    await access(root);
    await access(binaries);
    await releaseOwnedBuiltSessionTemporary(root);
    await removeOwnedBuiltSessionTemporary(root);
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    await access(binaries);
    await disposeFinishedOwnedBuiltSessionTemporaries();
    await expect(access(binaries)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
