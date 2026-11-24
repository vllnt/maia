import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import {
  type BoundedStdinRequest,
  CliArgumentError,
} from "../command-line/input/index.js";

import { readTextInput } from "./text-input.js";

const MEBIBYTE = 1024 * 1024;

const stdinOf = (text: string) => {
  const requests: BoundedStdinRequest[] = [];
  return {
    requests,
    stdin: (request: BoundedStdinRequest) => {
      requests.push(request);
      return Effect.succeed(text);
    },
  };
};

const withFile = async (
  content: string | Uint8Array,
  run: (path: string) => Promise<void>,
) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-text-input-"));
  try {
    const path = join(directory, "text.md");
    writeFileSync(path, content);
    await run(path);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

const failure = async (effect: ReturnType<typeof readTextInput>) => {
  const error = await Effect.runPromise(Effect.flip(effect));
  assert.ok(error instanceof CliArgumentError);
  return error.message;
};

void test("reads a file exactly as written, and never touches standard input", async () => {
  const piped = stdinOf("piped");
  await withFile("one\r\n\ttwo\n\n", async (path) => {
    assert.equal(
      await Effect.runPromise(
        readTextInput(path, { stdin: piped.stdin, stdinIsTerminal: true }, "x"),
      ),
      "one\r\n\ttwo\n\n",
    );
  });
  assert.deepEqual(piped.requests, []);
});

void test("reads standard input for '--file -', or for no --file when it is not a terminal, within its bounds", async () => {
  const piped = stdinOf("piped\n");
  const asked = await Effect.runPromise(
    readTextInput("-", { stdin: piped.stdin, stdinIsTerminal: true }, "goal"),
  );
  const implied = await Effect.runPromise(
    readTextInput(
      undefined,
      { stdin: piped.stdin, stdinIsTerminal: false },
      "goal",
    ),
  );
  assert.deepEqual([asked, implied], ["piped\n", "piped\n"]);
  assert.deepEqual(piped.requests, [
    { label: "goal", maxBytes: MEBIBYTE, maxChunks: 1024 },
    { label: "goal", maxBytes: MEBIBYTE, maxChunks: 1024 },
  ]);
});

void test("never prompts: a terminal and no --file is a usage error that names the noun and both ways", async () => {
  const piped = stdinOf("piped");
  assert.equal(
    await failure(
      readTextInput(
        undefined,
        { stdin: piped.stdin, stdinIsTerminal: true },
        "instructions",
      ),
    ),
    "Give the instructions with '--file <path>', or on standard input.",
  );
  assert.deepEqual(piped.requests, []);
});

void test("a standard input that is missing is a usage error", async () => {
  assert.equal(
    await failure(readTextInput(undefined, { stdinIsTerminal: false }, "x")),
    "Standard input is unavailable.",
  );
});

void test("a file that is a directory, missing, over the limit or not UTF-8 is a usage error that names no path", async () => {
  const io = { stdin: stdinOf("").stdin, stdinIsTerminal: false };
  const directory = await failure(readTextInput(tmpdir(), io, "x"));
  assert.equal(directory, "Option '--file' must name a readable file.");
  await withFile("", async (path) => {
    const missing = await failure(readTextInput(`${path}.absent`, io, "x"));
    assert.equal(missing, "Option '--file' must name a readable file.");
    assert.equal(missing.includes(path), false);
  });
  await withFile(new Uint8Array(MEBIBYTE + 1), async (path) => {
    assert.equal(
      await failure(readTextInput(path, io, "x")),
      `Option '--file' must name a file of at most ${String(MEBIBYTE)} bytes.`,
    );
  });
  await withFile(new Uint8Array([255, 254, 253]), async (path) => {
    assert.equal(
      await failure(readTextInput(path, io, "x")),
      "Option '--file' must name a UTF-8 file.",
    );
  });
});
