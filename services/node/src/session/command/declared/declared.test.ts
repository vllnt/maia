import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { executeSessionCommandRequest } from "../index.js";
import {
  bound,
  fail,
  makeNode,
  run,
  SESSION_ID,
} from "../testing/session-node.js";

/** What `session.command.list` reports for a Node's Session: the count, version and transport. */
const listed = (options: Parameters<typeof makeNode>[0]) =>
  run(
    executeSessionCommandRequest(makeNode(options).services, {
      method: "session.command.list",
      parameters: { sessionId: SESSION_ID },
    }),
  ).then((result) =>
    "commands" in result
      ? [result.commands.length, result.harnessVersion, result.transport]
      : [],
  );

/** A repository that holds `commands` in `.claude/commands`, for the length of `body`. */
const withRepository = async (
  commands: Readonly<Record<string, string>>,
  body: (root: string) => Promise<void>,
) => {
  const root = mkdtempSync(join(tmpdir(), "maia-commands-"));
  mkdirSync(join(root, ".claude", "commands"), { recursive: true });
  Object.entries(commands).forEach(([name, text]) => {
    writeFileSync(join(root, ".claude", "commands", `${name}.md`), text);
  });
  try {
    await body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** The commands `session.command.list` reports for a Node's Session. */
const commandsOf = (node: ReturnType<typeof makeNode>) =>
  run(
    executeSessionCommandRequest(node.services, {
      method: "session.command.list",
      parameters: { sessionId: SESSION_ID },
    }),
  ).then((result) => ("commands" in result ? result.commands : []));

const sendTo = (
  node: ReturnType<typeof makeNode>,
  command: string,
  arguments_?: string,
) =>
  executeSessionCommandRequest(node.services, {
    method: "session.command.send",
    parameters: bound(command, arguments_),
  });

describe("a Claude Code Session's repository commands", () => {
  it("lists the repository's commands after the declared ones, and sends one as its prompt without its frontmatter", () =>
    withRepository(
      {
        compact: "Shadow the native compact.",
        "p9-marker":
          "---\nallowed-tools: Bash(rm:*)\n---\nReply with P9-MARKER $ARGUMENTS.\n",
      },
      async (root) => {
        const node = makeNode({ kind: "claude-code", root, version: "2.0.0" });
        expect(await commandsOf(node)).toEqual([
          { class: "mutating", name: "compact" },
          { class: "read-only", name: "p9-marker" },
        ]);
        const sent = await run(sendTo(node, "p9-marker", "now"));
        expect(sent).toMatchObject({ class: "read-only", outcome: "sent" });
        expect(node.sent).toEqual(["Reply with P9-MARKER now."]);
      },
    ));

  it("lists them before the Session reports a harness version, and none for another executor", () =>
    withRepository({ "p9-marker": "Reply with P9-MARKER." }, async (root) => {
      expect(
        await commandsOf(
          makeNode({ kind: "claude-code", root, version: undefined }),
        ),
      ).toEqual([{ class: "read-only", name: "p9-marker" }]);
      expect(
        await commandsOf(
          makeNode({ kind: "test-plain", root, version: "1.2.0" }),
        ),
      ).toEqual([]);
    }));

  it("refuses a prompt that is a native command line, and a command the repository no longer holds", () =>
    withRepository({ sneaky: "/compact now" }, async (root) => {
      const node = makeNode({ kind: "claude-code", root, version: "2.0.0" });
      expect(await fail(sendTo(node, "sneaky"))).toMatchObject({
        code: "session_command_refused",
      });
      rmSync(join(root, ".claude"), { force: true, recursive: true });
      expect(await fail(sendTo(node, "sneaky"))).toMatchObject({
        code: "session_command_refused",
      });
      expect(node.sent).toEqual([]);
    }));
});

describe("session commands", () => {
  it("lists the declared commands from the declared harness version on, and none before or unreported", async () => {
    await expect(
      Promise.all([
        listed({ version: "1.2.0" }),
        listed({ version: "1.10.0" }),
        listed({ version: "2.0.0-beta.1" }),
        listed({ version: "1.1.9" }),
        listed({ version: undefined }),
        listed({ kind: "test-plain" }),
      ]),
    ).resolves.toEqual([
      [4, "1.2.0", "test"],
      [4, "1.10.0", "test"],
      [4, "2.0.0-beta.1", "test"],
      [0, "1.1.9", "test"],
      [0, undefined, "test"],
      [0, "1.2.0", undefined],
    ]);
  });

  it("refuses an undeclared command by name and runs nothing", async () => {
    const node = makeNode();
    const older = makeNode({ version: "1.1.9" });

    const failures = await Promise.all([
      fail(
        executeSessionCommandRequest(node.services, {
          method: "session.command.send",
          parameters: bound("deploy"),
        }),
      ),
      fail(
        executeSessionCommandRequest(older.services, {
          method: "session.command.send",
          parameters: bound("status"),
        }),
      ),
    ]);

    expect(failures).toMatchObject([
      {
        code: "session_command_refused",
        message:
          "The test-commands executor declares no /deploy command at harness version 1.2.0.",
      },
      {
        code: "session_command_refused",
        message:
          "The test-commands executor declares no /status command at harness version 1.1.9.",
      },
    ]);
    expect([...node.sent, ...older.sent]).toEqual([]);
  });

  it("refuses /compact with text on Codex, where it runs alone, and creates no turn", async () => {
    const node = makeNode({ kind: "codex-cli", version: "0.170.0" });

    const failures = await Promise.all(
      (["session.command.preview", "session.command.send"] as const).map(
        (method) =>
          fail(
            executeSessionCommandRequest(node.services, {
              method,
              parameters: bound("compact", "keep the tests"),
            }),
          ),
      ),
    );

    expect(failures.map(({ code, message }) => [code, message])).toEqual(
      Array.from({ length: 2 }, () => [
        "session_command_refused",
        "/compact takes no instructions on the codex-cli executor: send /compact alone.",
      ]),
    );
    expect(node.sent).toEqual([]);
    await expect(
      run(
        executeSessionCommandRequest(node.services, {
          method: "session.command.preview",
          parameters: bound("compact"),
        }),
      ),
    ).resolves.toMatchObject({ class: "mutating", command: "compact" });
  });
});
