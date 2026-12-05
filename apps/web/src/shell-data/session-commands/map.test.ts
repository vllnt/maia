import { describe, expect, it } from "vitest";

import { statusLineOf } from "../../preview-shell/conversation/commands";
import { CLAUDE_LIST } from "../../testing/session-command-fixtures";

import {
  CHANGED_WORDS,
  type CommandList,
  doesOf,
  entryOf,
  EXPIRED_WORDS,
  failureWordsOf,
  harnessOf,
  lineOf,
  NO_EXECUTOR_WORDS,
  OPERATION_ID,
  REFUSAL_WORDS,
  REFUSED_WORDS,
} from "./map";

const LIST = CLAUDE_LIST as CommandList;

describe("entryOf", () => {
  it("lists each class with what its row says", () => {
    expect(entryOf({ class: "mutating", name: "compact" })).toEqual({
      class: "mutating",
      name: "compact",
      summary: "Asks before it runs",
      takesArguments: true,
    });
    expect(entryOf({ class: "read-only", name: "review" })).toEqual({
      class: "read-only",
      name: "review",
      summary: "Runs as the next turn",
      takesArguments: true,
    });
    expect(
      entryOf({ class: "mutating", name: "compact", takesArguments: false }),
    ).toMatchObject({ takesArguments: false });
    expect(
      entryOf({ class: "custom", description: "Deploy", name: "ship" }),
    ).toEqual({
      class: "custom",
      name: "ship",
      summary: "Deploy",
      takesArguments: true,
    });
    expect(entryOf({ class: "custom", name: "ship" }).summary).toBe(
      "This Project's own command",
    );
  });

  it.each([
    ["login", "Sign in from Settings › CLIs and accounts."],
    ["permissions", "Choose permissions when you start a Session."],
    [
      "working-directory",
      "Start a Session in the folder or worktree you need.",
    ],
    ["mcp-servers", "Maia manages this Session's MCP servers."],
  ] as const)(
    "says what to do in the app instead of a refused %s command",
    (reason, words) => {
      expect(
        entryOf({
          class: "refused",
          name: "x",
          operation: "connection.login.start",
          reason,
        }),
      ).toEqual({
        class: "refused",
        name: "x",
        summary: words,
        takesArguments: false,
      });
    },
  );
});

describe("harnessOf", () => {
  it("names the executor for the group and keeps the Node's order", () => {
    const harness = harnessOf(LIST);
    expect(harness.executor).toBe("Claude Code");
    expect(harness.entries.map(({ name }) => name)).toEqual(
      LIST.commands.map(({ name }) => name),
    );
    expect(harnessOf({ ...LIST, executor: "codex-cli" }).executor).toBe(
      "Codex",
    );
    expect(harnessOf({ ...LIST, executor: "other-cli" }).executor).toBe(
      "other-cli",
    );
  });
});

describe("failureWordsOf", () => {
  it.each([
    [{ code: "session_command_refused", text: "x" }, REFUSED_WORDS],
    [{ code: "command_not_implemented", text: "x" }, NO_EXECUTOR_WORDS],
    [
      {
        code: "storage_conflict",
        text: "The command confirmation has expired; preview the command again.",
      },
      EXPIRED_WORDS,
    ],
    [
      {
        code: "storage_conflict",
        text: "The command confirmation no longer matches its preview.",
      },
      CHANGED_WORDS,
    ],
    [{ code: "conflict", text: "The Session changed." }, CHANGED_WORDS],
    [
      { text: "The Node did not answer. Check that it is running." },
      "The Node did not answer. Check that it is running.",
    ],
    [
      { text: "Run session.command.preview first." },
      "The Node did not run the command.",
    ],
  ])("says %j as %s", (failure, words) => {
    expect(failureWordsOf(failure)).toBe(words);
  });
});

describe("lineOf and doesOf", () => {
  it("writes the line as typed and what it does", () => {
    expect(lineOf("compact")).toBe("/compact");
    expect(lineOf("review", "the tests")).toBe("/review the tests");
    expect(doesOf("compact")).toMatch(/summarizes the conversation/u);
    expect(doesOf("review")).toBe(
      "It runs /review on this Session's executor.",
    );
  });
});

describe("the words a person reads", () => {
  it("never name an operation ID or a method", () => {
    const shown = [
      ...Object.values(REFUSAL_WORDS),
      ...harnessOf(LIST).entries.map(({ summary }) => summary),
      REFUSED_WORDS,
      CHANGED_WORDS,
      EXPIRED_WORDS,
      NO_EXECUTOR_WORDS,
      failureWordsOf({ text: "Use connection.login.start instead." }),
      doesOf("compact"),
      doesOf("review"),
      statusLineOf({ line: "/compact", sessionId: "s", status: "previewing" }),
      statusLineOf({ line: "/compact", sessionId: "s", status: "confirming" }),
      statusLineOf({ line: "/compact", sessionId: "s", status: "done" }),
    ];
    expect(OPERATION_ID.test("session.command.list")).toBe(true);
    expect(shown.filter((words) => OPERATION_ID.test(words))).toEqual([]);
  });
});
