import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { protocolErrorSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { RunDesktopNodeOptions } from "../../application/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  expectInvalidWithoutStartup,
  VERSION,
} from "../../testing/command-line-harness.js";
import { runNodeCli } from "../index.js";

describe("maia-node error file option", () => {
  const WRITABLE_PACKAGE =
    "The managed Pi worker package is writable by group or others.";

  /** Runs a start whose Node fails with `message`, or succeeds when `fails` is false. */
  const start = (
    arguments_: readonly string[],
    fails = true,
    message = WRITABLE_PACKAGE,
  ) => {
    const stderr: string[] = [];
    const starts: RunDesktopNodeOptions[] = [];
    return Effect.runPromise(
      runNodeCli(arguments_, {
        dependencies: {
          startDesktop: (options) => {
            starts.push(options);
            return fails
              ? Effect.fail(makeNodeRuntimeError("path_invalid", message))
              : Effect.void;
          },
        },
        io: {
          stderr: (text) => {
            stderr.push(text);
          },
          stdout: () => {
            /* A start writes nothing these tests read on stdout. */
          },
        },
        version: VERSION,
      }),
    ).then((code) => ({ code, starts, stderr: stderr.join("") }));
  };
  const failingStart = (arguments_: readonly string[]) => start(arguments_);

  it("hands the start nothing new, and a start that succeeds leaves the file empty", async () => {
    const folder = await mkdtemp(join(tmpdir(), "maia-node-error-file-"));
    const errorFile = join(folder, "error.json");
    try {
      const result = await start(
        ["--desktop", "--error-file", errorFile],
        false,
      );

      expect(result.code).toBe(0);
      expect(result.starts).toEqual([
        { io: expect.anything(), version: VERSION },
      ]);
      expect(await readFile(errorFile, "utf8")).toBe("");
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  });

  it("writes a failed start's JSON error line to the file, owner-only, beside the text on stderr", async () => {
    const folder = await mkdtemp(join(tmpdir(), "maia-node-error-file-"));
    const errorFile = join(folder, "error.json");
    try {
      const result = await failingStart([
        "--profile",
        "work",
        "--error-file",
        errorFile,
      ]);

      expect(result.code).toBe(70);
      expect(result.stderr).toBe(
        `maia-node: ${WRITABLE_PACKAGE}\nRun 'maia-node --help' for usage.\n`,
      );
      expect(JSON.parse(await readFile(errorFile, "utf8"))).toEqual({
        error: {
          code: "path_invalid",
          message: WRITABLE_PACKAGE,
          retryable: false,
        },
        ok: false,
      });
      const written = await stat(errorFile);
      expect(written.mode & 0o777).toBe(0o600);
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  });

  /** The error of the line a failed start wrote to `--error-file`, and that of its `--json` stderr line. */
  const writtenErrors = async (message: string) => {
    const folder = await mkdtemp(join(tmpdir(), "maia-node-error-file-"));
    const errorFile = join(folder, "error.json");
    try {
      const result = await start(
        ["--json", "--error-file", errorFile],
        true,
        message,
      );
      expect(result.code).toBe(70);
      const line = (text: string) =>
        (JSON.parse(text) as { error: unknown }).error;
      return [line(await readFile(errorFile, "utf8")), line(result.stderr)];
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  };

  it("cuts a failed start's long message so its error stays one the protocol error schema accepts", async () => {
    const reason = "The local runtime directory could not be prepared: ";
    const errors = await writtenErrors(`${reason}${"x".repeat(1100)}`);

    errors.forEach((error) => {
      const checked = protocolErrorSchema.safeParse(error);
      expect(checked.success).toBe(true);
      const { message } = error as { message: string };
      expect(message).toHaveLength(1024);
      expect(message.startsWith(reason)).toBe(true);
      expect(message.endsWith("...")).toBe(true);
    });
  });

  it("never cuts a long message between the halves of a surrogate pair", async () => {
    const errors = await writtenErrors(
      `${"x".repeat(1020)}${"\u{1F600}".repeat(10)}`,
    );

    errors.forEach((error) => {
      expect(protocolErrorSchema.safeParse(error).success).toBe(true);
      expect((error as { message: string }).message).toBe(
        `${"x".repeat(1020)}...`,
      );
    });
  });

  it("names the code for a failed start with no message", async () => {
    const errors = await writtenErrors("");

    errors.forEach((error) => {
      expect(protocolErrorSchema.safeParse(error).success).toBe(true);
      expect(error).toMatchObject({
        code: "path_invalid",
        message: "path_invalid",
      });
    });
  });

  it("still reports on stderr when the file cannot be created", async () => {
    const result = await failingStart([
      "--json",
      "--error-file",
      join(tmpdir(), "maia-node-missing-folder", "nested", "error.json"),
    ]);

    expect(result.code).toBe(70);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: "path_invalid", message: WRITABLE_PACKAGE },
      ok: false,
    });
  });

  it("rejects a relative, missing, duplicate or out-of-context error file before startup", () => {
    const invalidArguments = [
      ["--error-file"],
      ["--error-file", "error.json"],
      ["--error-file", "/tmp/a", "--error-file", "/tmp/b"],
      ["help", "--error-file", "/tmp/a"],
      ["--version", "--error-file", "/tmp/a"],
      ["state", "check", "--error-file", "/tmp/a"],
    ] as const;

    invalidArguments.forEach((arguments_) => {
      expectInvalidWithoutStartup(["--json", ...arguments_]);
    });
  });
});
