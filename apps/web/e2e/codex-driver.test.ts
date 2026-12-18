import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  CODEX_DRIVER_MODELS,
  CODEX_DRIVER_SOURCE,
  CODEX_DRIVER_VERSION,
} from "./codex-driver.ts";

/** The JSON lines the stand-in writes back to the given messages. */
const exchange = (messages: readonly object[]): string[] => {
  const directory = mkdtempSync(join(tmpdir(), "codex-driver-"));
  try {
    const script = join(directory, "driver.cjs");
    writeFileSync(script, CODEX_DRIVER_SOURCE);
    const run = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      input: messages.map((message) => `${JSON.stringify(message)}\n`).join(""),
      timeout: 10_000,
    });
    expect(run.status).toBe(0);
    return run.stdout.split("\n").filter((line) => line.trim() !== "");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/**
 * Preloaded into the stand-in: each write to a thread's file stops halfway
 * while a second stand-in reads the thread, as the Node's history read can
 * while a turn writes, and notes the reader's exit status in `reads.log`.
 */
const HALF_WRITE_HOOK = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { basename, dirname, join } = require("node:path");
const write = fs.writeFileSync;
const read = { id: 1, method: "thread/read", params: { includeTurns: true, threadId: "t" } };
fs.writeFileSync = (file, data, ...rest) => {
  if (typeof file !== "string" || !basename(file).startsWith("thread-")) return write(file, data, ...rest);
  const text = String(data);
  write(file, text.slice(0, Math.floor(text.length / 2)));
  const reader = spawnSync(process.execPath, [process.argv[1]], { input: JSON.stringify(read) + "\\n" });
  fs.appendFileSync(join(dirname(file), "reads.log"), String(reader.status) + "\\n");
  return write(file, text, ...rest);
};
`;

/** The exit statuses of the readers that read thread `t` while one turn wrote it. */
const readsDuringTurn = (): string[] => {
  const directory = mkdtempSync(join(tmpdir(), "codex-driver-"));
  try {
    const script = join(directory, "driver.cjs");
    const hook = join(directory, "half-write.cjs");
    writeFileSync(script, CODEX_DRIVER_SOURCE);
    writeFileSync(hook, HALF_WRITE_HOOK);
    const turn = {
      id: 1,
      method: "turn/start",
      params: { input: [{ text: "first", type: "text" }], threadId: "t" },
    };
    const run = spawnSync(process.execPath, ["--require", hook, script], {
      encoding: "utf8",
      input: `${JSON.stringify(turn)}\n`,
      timeout: 20_000,
    });
    expect(run.status).toBe(0);
    return readFileSync(join(directory, "reads.log"), "utf8")
      .trim()
      .split("\n");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** A turn input of one text part. */
const text = (words: string) => [{ text: words, type: "text" }];

/** A `turn/start` request of thread `t` with `words`. */
const start = (id: number, words: string) => ({
  id,
  method: "turn/start",
  params: { input: text(words), threadId: "t" },
});

describe("the Codex stand-in", () => {
  it("answers a thread listing with an empty page", () => {
    expect(
      exchange([{ id: 1, method: "thread/list", params: { limit: 50 } }]),
    ).toEqual(['{"id":1,"result":{"data":[],"nextCursor":null}}']);
  });

  it("answers the configuration read with no MCP server, as a Session start reads it", () => {
    expect(
      exchange([{ id: 1, method: "config/read", params: { cwd: "/work" } }]),
    ).toEqual(['{"id":1,"result":{"config":{},"origins":{}}}']);
  });

  it("lists its models with one hidden, as Codex's model/list does", () => {
    const [line = ""] = exchange([{ id: 3, method: "model/list", params: {} }]);
    CODEX_DRIVER_MODELS.forEach((model) => {
      expect(line).toContain(`"hidden":false,"id":`);
      expect(line).toContain(`"model":"${model}"`);
    });
    expect(line).toContain('"hidden":true');
  });

  it("refuses a method it does not know, so no request waits on it", () => {
    expect(exchange([{ id: 2, method: "thread/unknown", params: {} }])).toEqual(
      [
        '{"error":{"code":-32601,"message":"Method not found: thread/unknown"},"id":2}',
      ],
    );
  });

  it("reads a thread back with each item under the turn that made it", () => {
    const lines = exchange([
      start(1, "first"),
      start(2, "second"),
      {
        id: 3,
        method: "thread/read",
        params: { includeTurns: true, threadId: "t" },
      },
    ]);
    const started = lines
      .map(
        (line) =>
          /^\{"id":[12],"result":\{"turn":\{"id":"([^"]+)"/u.exec(line)?.[1],
      )
      .filter((id) => id !== undefined);
    const turns = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          result: Schema.Struct({
            thread: Schema.Struct({
              turns: Schema.Array(
                Schema.Struct({
                  id: Schema.String,
                  items: Schema.Array(Schema.Struct({ type: Schema.String })),
                }),
              ),
            }),
          }),
        }),
      ),
    )(lines.at(-1)).result.thread.turns;

    expect(turns.map(({ id }) => id)).toEqual(started);
    expect(turns.map(({ items }) => items.map(({ type }) => type))).toEqual([
      ["userMessage", "commandExecution", "agentMessage"],
      ["userMessage", "commandExecution", "agentMessage"],
    ]);
  });

  it("grows a thread to the count a Fill turn names, with every item kind", () => {
    const lines = exchange([
      {
        id: 4,
        method: "turn/start",
        params: { input: [{ text: "Fill: 40", type: "text" }], threadId: "t" },
      },
      {
        id: 5,
        method: "thread/read",
        params: { includeTurns: true, threadId: "t" },
      },
    ]);
    const items = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          result: Schema.Struct({
            thread: Schema.Struct({
              turns: Schema.Array(
                Schema.Struct({
                  items: Schema.Array(Schema.Struct({ type: Schema.String })),
                }),
              ),
            }),
          }),
        }),
      ),
    )(lines.at(-1)).result.thread.turns[0]?.items;
    expect(items).toHaveLength(40);
    expect(new Set(items?.map(({ type }) => type))).toEqual(
      new Set([
        "agentMessage",
        "commandExecution",
        "fileChange",
        "mcpToolCall",
        "userMessage",
        "webSearch",
      ]),
    );
  });

  it("pages a filled thread two items a turn through thread/turns/list", () => {
    const lines = exchange([
      {
        id: 6,
        method: "turn/start",
        params: { input: [{ text: "Fill: 10", type: "text" }], threadId: "p" },
      },
      { id: 7, method: "thread/read", params: { threadId: "p" } },
      {
        id: 8,
        method: "thread/turns/list",
        params: { cursor: "2", limit: 2, threadId: "p" },
      },
    ]);
    const page = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          result: Schema.Struct({
            data: Schema.Array(
              Schema.Struct({ items: Schema.Array(Schema.Unknown) }),
            ),
            nextCursor: Schema.NullOr(Schema.String),
          }),
        }),
      ),
    )(lines.at(-1)).result;
    expect(
      lines.some((line) => line.includes('"historyMode":"paginated"')),
    ).toBe(true);
    expect(page.data.map(({ items }) => items.length)).toEqual([2, 2]);
    expect(page.nextCursor).toBe("4");
  });

  it("lets another process read a thread while a turn writes it", () => {
    const statuses = readsDuringTurn();
    expect(statuses.length).toBeGreaterThan(0);
    expect(new Set(statuses)).toEqual(new Set(["0"]));
  });

  it("does not answer a reply to a request it never sent", () => {
    expect(exchange([{ id: 3, result: {} }])).toEqual([]);
  });

  it("holds a Hold: turn until a steer ends it with the steer's words", () => {
    const lines = exchange([
      {
        id: 4,
        method: "turn/start",
        params: { input: text("Hold: long task"), threadId: "thread_hold" },
      },
      {
        id: 5,
        method: "turn/steer",
        params: {
          expectedTurnId: "turn_0001",
          input: text("change of plan"),
          threadId: "thread_hold",
        },
      },
    ]);
    const settled = lines.filter((line) => line.includes('"turn/completed"'));
    expect(lines).toContain('{"id":5,"result":{"turnId":"turn_0001"}}');
    expect(lines.join("\n")).toContain('"text":"Steered: change of plan"');
    expect(settled).toHaveLength(1);
    expect(settled[0]).toContain('"status":"completed"');
  });

  it("keeps a held turn open through a goal context update until interrupted", () => {
    const goal =
      '<maia-goal revision="1" version="1">\nKeep the tree tidy\n</maia-goal>\n\nThis changed while the turn runs and replaces what the turn started with.';
    const lines = exchange([
      start(1, "Hold: long task"),
      {
        id: 2,
        method: "turn/steer",
        params: {
          expectedTurnId: "turn_0001",
          input: text(goal),
          threadId: "t",
        },
      },
      {
        id: 3,
        method: "turn/interrupt",
        params: { threadId: "t", turnId: "turn_0001" },
      },
    ]);
    expect(lines).toContain('{"id":2,"result":{"turnId":"turn_0001"}}');
    const settled = lines.filter((line) => line.includes('"turn/completed"'));
    expect(settled).toHaveLength(1);
    expect(settled[0]).toContain('"status":"interrupted"');
  });

  it("carries out an Edit: plan in the thread's folder and reports the file change, then the check", () => {
    const folder = mkdtempSync(join(tmpdir(), "codex-driver-folder-"));
    try {
      const plan = (path: string, check: readonly string[]) =>
        `Edit: ${JSON.stringify({ check, content: "one\ntwo\n", path })}`;
      const lines = exchange([
        { id: 1, method: "thread/start", params: { cwd: folder } },
        {
          id: 2,
          method: "turn/start",
          params: {
            input: text(plan("notes/out.txt", ["test", "-s", "notes/out.txt"])),
            threadId: "thread_0001",
          },
        },
        {
          id: 3,
          method: "turn/start",
          params: {
            input: text(plan("notes/out.txt", ["test", "-e", "missing"])),
            threadId: "thread_0001",
          },
        },
        {
          id: 4,
          method: "turn/start",
          params: {
            input: text(plan("../outside.txt", ["true"])),
            threadId: "thread_0001",
          },
        },
        {
          id: 5,
          method: "turn/start",
          params: {
            input: text(plan("..notes.txt", ["true"])),
            threadId: "thread_0001",
          },
        },
      ]).join("\n");
      expect(readFileSync(join(folder, "notes/out.txt"), "utf8")).toBe(
        "one\ntwo\n",
      );
      expect(lines).toContain(
        '"changes":[{"diff":"+one\\n+two","kind":{"type":"add"},"path":"notes/out.txt"}]',
      );
      expect(lines).toContain(
        '"changes":[{"diff":"-one\\n-two\\n+one\\n+two","kind":{"type":"update"},"path":"notes/out.txt"}]',
      );
      expect(lines).toContain('"command":"test -s notes/out.txt","exitCode":0');
      expect(lines).toContain('"command":"test -e missing","exitCode":1');
      expect(lines).toContain(
        '"text":"Edited notes/out.txt; test -s notes/out.txt exited 0"',
      );
      expect(lines).toContain(
        '"text":"Edited notes/out.txt; test -e missing exited 1"',
      );
      expect(lines).toContain('"text":"Edited: error: the plan needs a path');
      expect(lines).not.toContain('"path":"../outside.txt"');
      expect(readFileSync(join(folder, "..notes.txt"), "utf8")).toBe(
        "one\ntwo\n",
      );
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it("refuses a steer when no turn is held", () => {
    expect(
      exchange([
        { id: 6, method: "turn/steer", params: { expectedTurnId: "turn_9" } },
      ]),
    ).toEqual([
      '{"error":{"code":-32600,"message":"No running turn to steer."},"id":6}',
    ]);
  });
});

describe("the stand-in's version", () => {
  it("prints its version for --version and exits, reading no input", () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-driver-"));
    try {
      const script = join(directory, "driver.cjs");
      writeFileSync(script, CODEX_DRIVER_SOURCE);
      const run = spawnSync(process.execPath, [script, "--version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      });
      expect(run.status).toBe(0);
      expect(run.stdout).toBe(`codex-cli ${CODEX_DRIVER_VERSION}\n`);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
