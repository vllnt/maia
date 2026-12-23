import { randomUUID } from "node:crypto";

import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, test } from "@playwright/test";

import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { type BareProject, seedBare } from "../seed/seed.ts";
import {
  runCli,
  runCliAtTerminal,
  startNode,
  type TestNode,
} from "../stack/node.ts";

/**
 * TEST INFRASTRUCTURE for the collaboration primitives' journeys. Each
 * spec drives one primitive through the built CLI against a fresh built
 * Node whose Codex is the stand-in (`codex-driver.ts`), as a person and
 * their Sessions do. A Session's turn scripts the stand-in: `Call: <tool>
 * <JSON>` makes it call one of Maia's worker tools with the Session's own
 * credential, as a model would, and reply with the tool's text.
 */
export type PrimitivesNode = {
  readonly node: TestNode;
  readonly seeded: Readonly<Record<"docs" | "web", BareProject>>;
};

/** A Session on the Node: what a turn, a tool call or a read acts on. */
export type Actor = {
  readonly node: PrimitivesNode;
  readonly sessionId: string;
};

/** Placeholder panel origin for CLI specs that run no HTTPS front. */
const CLI_ONLY_ORIGIN = "https://127.0.0.1:9";

/** A fresh CLI Node for the spec's tests, with the stand-in Codex on the Web Project. */
export const useNode = (): (() => PrimitivesNode) => {
  const held: { node?: PrimitivesNode } = {};
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    const node = await startNode(CLI_ONLY_ORIGIN, {
      codexDriver: CODEX_DRIVER_SOURCE,
    });
    try {
      held.node = { node, seeded: await seedBare(node, ["web"]) };
    } catch (error: unknown) {
      await node.stop();
      throw error;
    }
  });
  test.afterAll(async () => {
    await held.node?.node.stop();
  });
  return () => {
    if (held.node === undefined) throw new Error("The Node did not start.");
    return held.node;
  };
};

/** The value at `path` of parsed JSON; a missing step fails with what was there. */
export const at = (
  value: unknown,
  ...path: readonly (number | string)[]
): unknown =>
  path.reduce<unknown>((current, key) => {
    if (typeof current !== "object" || current === null)
      throw new Error(`No ${String(key)} in ${JSON.stringify(current)}`);
    return Reflect.get(current, key);
  }, value);

/** The string at `path` of parsed JSON. */
export const textAt = (
  value: unknown,
  ...path: readonly (number | string)[]
): string => {
  const found = at(value, ...path);
  if (typeof found !== "string")
    throw new Error(`Expected text at ${path.join(".")}: ${String(found)}`);
  return found;
};

/** A new command id: each mutation names its own. */
export const commandId = (): string =>
  `cmd_${randomUUID().replaceAll("-", "")}`;

/** `maia --json <arguments>`: its result, or the test fails with what it printed. */
export const cli = async (
  node: PrimitivesNode,
  cliArguments: readonly string[],
  input?: string,
): Promise<unknown> => {
  const { code, stdout } = await runCli(
    node.node,
    ["--json", ...cliArguments],
    input,
  );
  expect(code, `maia ${cliArguments.join(" ")}: ${stdout}`).toBe(0);
  const printed: unknown = JSON.parse(stdout);
  return at(printed, "result", "result");
};

/**
 * A person's Session on the Web Project with a first message; `coding`
 * gives it a worktree, which a Session needs to ask a person or to make
 * a child that writes.
 */
export const startSession = async (
  node: PrimitivesNode,
  text: string,
  { coding = false }: { readonly coding?: boolean } = {},
): Promise<Actor & { readonly turnId: string }> => {
  const created = await cli(node, [
    "session",
    "create",
    "--project",
    node.seeded.web.projectId,
    "--harness",
    EXECUTOR_IDS.codex,
    ...(coding ? ["--base", "main"] : []),
    "--text",
    text,
  ]);
  return {
    node,
    sessionId: textAt(created, "items", 0, "sessionId"),
    turnId: textAt(created, "items", 0, "turnId"),
  };
};

/** `maia session show`: the Session's record. */
export const sessionOf = async ({ node, sessionId }: Actor): Promise<unknown> =>
  at(await cli(node, ["session", "show", sessionId]), "session");

/** The Session's revision, which a change names. */
export const revisionOf = async (actor: Actor): Promise<string> =>
  textAt(await sessionOf(actor), "revision");

/** Sends `text` to the Session as the person; it queues unless `--now` steers. */
export const send = async (
  { node, sessionId }: Actor,
  text: string,
  delivery: "--now" | "--queue" = "--queue",
): Promise<string> =>
  textAt(
    await cli(
      node,
      [
        "session",
        "turn",
        "send",
        "--session",
        sessionId,
        "--prompt-stdin",
        delivery,
      ],
      text,
    ),
    "turnId",
  );

/** Waits for the turn to end: its state and the reply it gave. */
export const settled = async (
  node: PrimitivesNode,
  turnId: string,
): Promise<{ readonly reply: string; readonly state: string }> => {
  await cli(node, ["session", "turn", "wait", turnId, "--timeout", "60s"]);
  const shown = await cli(node, [
    "session",
    "turn",
    "show",
    turnId,
    "--include-content",
  ]);
  const reply = at(shown, "turn", "responseText");
  return {
    reply: typeof reply === "string" ? reply : "",
    state: textAt(shown, "turn", "state"),
  };
};

/** Sends `text` and returns the completed turn's reply. */
export const say = async (actor: Actor, text: string): Promise<string> => {
  const { reply, state } = await settled(actor.node, await send(actor, text));
  expect(state, reply).toBe("completed");
  return reply;
};

/**
 * The Session calls the worker tool `tool` with `input`, as its model
 * would: the tool's parsed result, or the test fails with the refusal.
 */
export const call = async (
  actor: Actor,
  tool: string,
  input: Readonly<Record<string, unknown>>,
): Promise<unknown> => {
  const reply = await say(actor, `Call: ${tool} ${JSON.stringify(input)}`);
  const prefix = `Called ${tool}: `;
  expect(reply.startsWith(prefix), reply).toBe(true);
  expect(reply.startsWith(`${prefix}error:`), reply).toBe(false);
  const result: unknown = JSON.parse(reply.slice(prefix.length));
  return result;
};

/**
 * The parent creates a child Session through its `session_create` tool: the
 * child as a Session to act on, and its record. With `goal`, the child has
 * that goal from the start.
 */
export const spawnChild = async (
  parent: Actor,
  {
    coding = false,
    goal,
    title,
  }: {
    readonly coding?: boolean;
    readonly goal?: Readonly<Record<string, unknown>>;
    readonly title: string;
  },
): Promise<Actor & { readonly record: unknown }> => {
  const created = await call(parent, "session_create", {
    commandId: commandId(),
    executor: EXECUTOR_IDS.codex,
    expectedRevision: "0",
    title,
    workspaceId: textAt(await sessionOf(parent), "workspaceId"),
    ...(coding ? { worktree: { baseRef: "main" } } : {}),
    ...(goal === undefined ? {} : { goal }),
  });
  const record = at(created, "session");
  return { node: parent.node, record, sessionId: textAt(record, "id") };
};

/** The parent sends its running child `text` through `turn_send`: the child's turn id. */
export const sendToChild = async (
  parent: Actor,
  child: Actor,
  text: string,
): Promise<string> =>
  textAt(
    await call(parent, "turn_send", {
      commandId: commandId(),
      expectedRevision: await revisionOf(child),
      input: { text, type: "text" },
      sessionId: child.sessionId,
    }),
    "receipt",
    "target",
    "id",
  );

/** The parent starts its child through `session_start`, then sends it `text`: the child's turn id. */
export const runChild = async (
  parent: Actor,
  child: Actor,
  text: string,
): Promise<string> => {
  await call(parent, "session_start", {
    commandId: commandId(),
    expectedRevision: await revisionOf(child),
    sessionId: child.sessionId,
  });
  return sendToChild(parent, child, text);
};

/** What the Session's executor holds of its conversation, oldest first, as `<role>: <text>`. */
export const historyOf = async ({
  node,
  sessionId,
}: Actor): Promise<readonly string[]> => {
  const read = await cli(node, [
    "session",
    "history",
    "read",
    sessionId,
    "--limit",
    "50",
  ]);
  const messages = at(read, "messages");
  return Array.isArray(messages)
    ? messages.map(
        (message: unknown) =>
          `${textAt(message, "role")}: ${textAt(message, "text")}`,
      )
    : [];
};

/**
 * Waits until the parent's executor answered a parent wake that names
 * every one of `lines`: the Node queued the wake turn and it ran.
 */
export const expectWake = async (
  parent: Actor,
  lines: readonly string[],
): Promise<void> => {
  const woken = async () => {
    const history = await historyOf(parent);
    return history.some(
      (message) =>
        message.startsWith("assistant: Heard: [Maia parent wake]") &&
        lines.every((line) => message.includes(line)),
    );
  };
  await expect
    .poll(woken, {
      message: `a parent wake naming ${lines.join(", ")}`,
      timeout: 60_000,
    })
    .toBe(true);
};

/** A person answers an inbox item at a terminal, one answer list per question. */
export const answerAtTerminal = async (
  node: PrimitivesNode,
  itemId: string,
  answers: readonly (readonly string[])[],
): Promise<void> => {
  const { code, stdout } = await runCliAtTerminal(node.node, [
    "--json",
    "inbox",
    "answer",
    itemId,
    "--answers",
    JSON.stringify(answers),
  ]);
  expect(code, stdout).toBe(0);
};
