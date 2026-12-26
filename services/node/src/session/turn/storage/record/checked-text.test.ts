import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { SESSION_COMMAND_REFUSED_ERROR_CODE } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { declareCapabilities } from "../../../../harness/registry/index.js";
import { NodeRuntimeError } from "../../../../runtime/errors/index.js";

import { checkTurnText, confirmedCommandText } from "./checked-text.js";

const TABLES: Parameters<typeof checkTurnText>[0] = {
  registrations: [
    {
      capabilities: declareCapabilities({
        interrupt: true,
        policyEnforcement: true,
        queue: true,
        turnStart: true,
      }),
      commands: {
        commands: [
          { class: "mutating", name: "compact" },
          {
            class: "refused",
            name: "login",
            operation: "connection.login.start",
            reason: "login",
          },
        ],
        from: "1.0.0",
        transport: "test",
      },
      id: "codex-cli",
    },
  ],
};

const refusal = (checked: ReturnType<typeof checkTurnText>) =>
  checked instanceof NodeRuntimeError
    ? { code: checked.code, message: checked.message }
    : checked;

describe("the declared-command guard (D-327, D-340)", () => {
  it("refuses a leading command the executor declares, in any class and case", () => {
    expect(
      refusal(checkTurnText(TABLES, "codex-cli", "  /Compact now")),
    ).toEqual({
      code: SESSION_COMMAND_REFUSED_ERROR_CODE,
      message:
        "/compact is a command of the codex-cli executor: run it as a Session command, not as a message.",
    });
    expect(refusal(checkTurnText(TABLES, "codex-cli", "/login"))).toEqual({
      code: SESSION_COMMAND_REFUSED_ERROR_CODE,
      message: "/login is refused: it changes login, which Maia owns.",
    });
  });

  it("refuses a declared command behind an invisible code point, and passes text that holds one inside", () => {
    // The six code points the guard once let through (X2a), then the same in the middle of a sentence.
    const invisible = [
      "\u200C",
      "\u200D",
      "\u00AD",
      "\u2061",
      "\u180E",
      "\u202E",
    ];
    expect(
      invisible
        .map((edge) => checkTurnText(TABLES, "codex-cli", `${edge}/compact`))
        .map((checked) =>
          checked instanceof NodeRuntimeError ? checked.code : checked,
        ),
    ).toEqual(invisible.map(() => SESSION_COMMAND_REFUSED_ERROR_CODE));
    const sentences = invisible.map((inside) => `see${inside}/compact`);
    expect(
      sentences.map((text) => checkTurnText(TABLES, "codex-cli", text)),
    ).toEqual(sentences);
  });

  it("passes text, an unknown slash word, another executor and a Node without tables", () => {
    expect(checkTurnText(TABLES, "codex-cli", "/tmp is full")).toBe(
      "/tmp is full",
    );
    expect(checkTurnText(TABLES, "codex-cli", "run /compact")).toBe(
      "run /compact",
    );
    expect(checkTurnText(TABLES, "claude-code", "/compact")).toBe("/compact");
    expect(checkTurnText(TABLES, undefined, "/compact")).toBe("/compact");
    expect(checkTurnText(undefined, "codex-cli", "/compact")).toBe("/compact");
  });

  it("writes a confirmed command as the line its turn carries", () => {
    expect(confirmedCommandText("review", "focus on tests")).toBe(
      "/review focus on tests",
    );
  });
});

const SOURCE_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

const sources = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });

/** The source files, relative to `src`, whose text matches `pattern`. */
const filesMatching = (pattern: RegExp): readonly string[] =>
  sources(SOURCE_ROOT)
    .filter((path) => pattern.test(readFileSync(path, "utf8")))
    .map((path) => relative(SOURCE_ROOT, path))
    .toSorted();

// The brand holds while the guard alone builds it: a cast anywhere else
// queues text no guard read. Build turn text with `checkTurnText`.
describe("who builds checked turn text", () => {
  it("casts to CheckedTurnText in the guard alone", () => {
    expect(
      filesMatching(/\bas\s+(?:unknown\s+as\s+)?CheckedTurnText\b/u),
    ).toEqual(["session/turn/storage/record/checked-text.ts"]);
  });

  it("queues a confirmed command line from session.command.* alone", () => {
    expect(filesMatching(/\bconfirmedCommandText\(/u)).toEqual([
      "session/command/confirm.ts",
      "session/command/goal-mirror.ts",
    ]);
  });
});
