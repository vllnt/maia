import { it } from "@effect/vitest";
import {
  botConfirmationRequiredSchema,
  principalConfirmResultSchema,
  projectListResultSchema,
  receiptGetResultSchema,
  sessionListResultSchema,
  sessionShowResultSchema,
  turnShowResultSchema,
  turnWaitResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  type BotClient as Bot,
  botClient,
  personClient,
  type ToolResult,
} from "./bot-recipe.js";
import {
  interactionCliResult,
  interactionTestPlatform,
  runInteractionTestCli,
} from "./built-interaction.js";
import { fakeExecutorAnswer } from "./executors/index.js";
import { setUpAsPerson, startFakeExecutorNode } from "./fake-executor-node.js";

// B6: the bot reference recipe. An always-on chat bot holds one operator bot
// token and drives a whole test Node through the bot endpoint at `/mcp`: it
// lists Sessions, starts one, sends a turn, reads the answer and asks for a
// confirmation. The bot client is a stub that speaks the stateless MCP
// revision over plain HTTP. A read runs at once. A change proposes and no more: it
// lands in the inbox of the person who added the bot, and runs as that person
// once they confirm it through the SDK.

const RECIPE = [
  "list",
  "start",
  "send",
  "read",
  "confirmation",
  "denial",
] as const;
const DENIAL_REASON = "Not now: keep the Session running.";
const PROMPT = "summarize the open pull requests";
/** Hang guard of one poll: far above a slow Session start, never an assertion. */
const POLL_DEADLINE = "30 seconds";

type Person = Effect.Success<ReturnType<typeof personClient>>;

const succeeded = (result: ToolResult): unknown => {
  expect(result.isError, JSON.stringify(result.value)).toBe(false);
  return result.value;
};

/** A change the bot asks for: the Node answers with a preview for a person, never a receipt. */
const propose = (bot: Bot, tool: string, values: object) =>
  Effect.gen(function* () {
    const required = botConfirmationRequiredSchema.parse(
      succeeded(yield* bot.call(tool, values)),
    );
    const commandId = String(required.preview.input.commandId);
    // Nothing ran: no receipt exists for the command the proposal would run.
    const receipt = yield* bot.call("receipt_get", { commandId });
    expect(receipt).toMatchObject({
      isError: true,
      value: { error: { code: "resource_not_found" } },
    });
    return { commandId, required };
  });

/** The person reads the proposal in their inbox and confirms the proposal they read. */
const confirm = (
  person: Person,
  { itemId }: { readonly itemId: string },
  botId: string,
) =>
  Effect.gen(function* () {
    const shown = yield* Effect.promise(() =>
      person.showInboxItem({ itemId }, { messageId: `request_show_${itemId}` }),
    );
    expect(shown).toMatchObject({
      confirmation: { principalId: botId, status: "pending" },
      item: { kind: "confirmation", state: "open" },
    });
    const decided = yield* Effect.promise(() =>
      person.respondToInboxItem(
        {
          commandId: `command_person_${itemId.slice("inbox_".length)}`,
          decision: "approve",
          itemId,
          requestDigest: shown.confirmation?.requestDigest ?? "",
        },
        { messageId: `request_confirm_${itemId}` },
      ),
    );
    expect(decided).toMatchObject({
      confirmation: { status: "confirmed" },
      executed: { proposedBy: botId },
      receipt: { proposedBy: botId },
    });
    expect("executed" in decided && decided.executed?.actorId).toBe(
      shown.item.principalId,
    );
    return shown.item.principalId;
  });

/** What a confirmed change ran, as the bot reads it back by its command ID. */
const ranTarget = (bot: Bot, commandId: string) =>
  Effect.map(
    bot.call("receipt_get", { commandId }),
    (result) => receiptGetResultSchema.parse(succeeded(result)).receipt.target,
  );

const showSession = (bot: Bot, sessionId: string) =>
  Effect.map(
    bot.call("session_show", { sessionId }),
    (result) => sessionShowResultSchema.parse(succeeded(result)).session,
  );

/** Re-reads the Session until it runs; returns its revision. */
const untilRunning = (bot: Bot, sessionId: string) => {
  const read: Effect.Effect<string, unknown> = Effect.gen(function* () {
    const session = yield* showSession(bot, sessionId);
    if (session.state === "running") return session.revision;
    yield* Effect.sleep("20 millis");
    return yield* read;
  });
  return read.pipe(Effect.timeout(POLL_DEADLINE));
};

/** Waits for the turn with bounded MCP waits, then reads its answer. */
const answerOf = (bot: Bot, turnId: string) => {
  const wait: Effect.Effect<void, unknown> = Effect.gen(function* () {
    const waited = turnWaitResultSchema.parse(
      succeeded(
        yield* bot.call("turn_wait", {
          mode: "all",
          turnIds: [turnId],
          waitMilliseconds: 4000,
        }),
      ),
    );
    if (!waited.satisfied) yield* wait;
  });
  return wait.pipe(
    Effect.timeout(POLL_DEADLINE),
    Effect.andThen(bot.call("turn_show", { turnId })),
    Effect.map((result) => turnShowResultSchema.parse(succeeded(result)).turn),
  );
};

/** Step 1: the bot finds the Workspace and lists its Sessions, none yet. */
const listSessions = (bot: Bot) =>
  Effect.gen(function* () {
    const [project] = projectListResultSchema.parse(
      succeeded(yield* bot.call("project_list", { limit: 10 })),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      succeeded(
        yield* bot.call("workspace_list", {
          limit: 10,
          projectId: project?.id ?? "",
        }),
      ),
    ).items;
    const listed = sessionListResultSchema.parse(
      succeeded(yield* bot.call("session_list", {})),
    );
    expect(listed.items).toEqual([]);
    return workspace?.id ?? "";
  });

/** Step 2: the bot proposes a new Session and its start; the person confirms each. */
const startSession = (
  bot: Bot,
  person: Person,
  {
    botId,
    workspaceId,
  }: { readonly botId: string; readonly workspaceId: string },
) =>
  Effect.gen(function* () {
    const created = yield* propose(bot, "session_create", {
      commandId: "bot_create",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId,
    });
    const personId = yield* confirm(
      person,
      created.required.confirmation,
      botId,
    );
    const { id: sessionId } = yield* ranTarget(bot, created.commandId);
    const started = yield* propose(bot, "session_start", {
      commandId: "bot_start",
      expectedRevision: (yield* showSession(bot, sessionId)).revision,
      sessionId,
    });
    yield* confirm(person, started.required.confirmation, botId);
    const listed = sessionListResultSchema.parse(
      succeeded(yield* bot.call("session_list", {})),
    );
    expect(listed.items.map((session) => session.id)).toEqual([sessionId]);
    return {
      personId,
      revision: yield* untilRunning(bot, sessionId),
      sessionId,
    };
  });

/** Step 3: the bot proposes a turn; the person confirms it. */
const sendTurn = (
  bot: Bot,
  person: Person,
  input: {
    readonly botId: string;
    readonly revision: string;
    readonly sessionId: string;
  },
) =>
  Effect.gen(function* () {
    const sent = yield* propose(bot, "turn_send", {
      commandId: "bot_send",
      expectedRevision: input.revision,
      input: { text: PROMPT, type: "text" },
      sessionId: input.sessionId,
    });
    expect(sent.required.preview.targets).toEqual([
      { id: input.sessionId, type: "session" },
    ]);
    yield* confirm(person, sent.required.confirmation, input.botId);
    const target = yield* ranTarget(bot, sent.commandId);
    expect(target.type).toBe("turn");
    return target.id;
  });

/**
 * Step 5: the bot asks for a change and gets a preview, not a receipt. The
 * item waits in the inbox of the person who added the bot, and nothing ran.
 */
const askForConfirmation = (
  bot: Bot,
  person: Person,
  input: {
    readonly botId: string;
    readonly personId: string;
    readonly sessionId: string;
  },
) =>
  Effect.gen(function* () {
    const before = yield* showSession(bot, input.sessionId);
    const { commandId, required } = yield* propose(bot, "session_stop", {
      commandId: "bot_stop",
      expectedRevision: before.revision,
      sessionId: input.sessionId,
    });
    expect(required).toMatchObject({
      confirmation: { by: "person" },
      operation: "session.stop",
      principalId: input.botId,
      status: "confirmation_required",
    });
    expect(required).not.toHaveProperty("receipt");
    const inbox = yield* Effect.promise(() =>
      person.listInbox({ limit: 10 }, { messageId: "request_inbox_list" }),
    );
    // The person settled the earlier proposals; this one alone waits for them.
    expect(
      inbox.items.filter(
        (item) => item.kind === "confirmation" && item.state === "open",
      ),
    ).toMatchObject([
      { itemId: required.confirmation.itemId, principalId: input.personId },
    ]);
    expect(yield* showSession(bot, input.sessionId)).toMatchObject({
      revision: before.revision,
      state: "running",
    });
    return { commandId, itemId: required.confirmation.itemId };
  });

/**
 * Step 6: the person declines the proposal with a reason. Polling the
 * proposal's command ID, the bot reads the person's decision: denied, by
 * whom and why. Nothing ran.
 */
const readDenial = (
  bot: Bot,
  person: Person,
  input: {
    readonly botId: string;
    readonly commandId: string;
    readonly itemId: string;
    readonly personId: string;
    readonly sessionId: string;
  },
) =>
  Effect.gen(function* () {
    const shown = yield* Effect.promise(() =>
      person.showInboxItem(
        { itemId: input.itemId },
        { messageId: "request_show_denial" },
      ),
    );
    yield* Effect.promise(() =>
      person.respondToInboxItem(
        {
          commandId: "command_person_denial",
          decision: "deny",
          itemId: input.itemId,
          reason: DENIAL_REASON,
          requestDigest: shown.confirmation?.requestDigest ?? "",
        },
        { messageId: "request_deny" },
      ),
    );
    const read = receiptGetResultSchema.parse(
      succeeded(yield* bot.call("receipt_get", { commandId: input.commandId })),
    );
    expect(read).toMatchObject({
      receipt: {
        actorId: input.personId,
        commandId: "command_person_denial",
        method: "inbox.respond",
        proposedBy: input.botId,
        target: { id: input.itemId, type: "inbox_item" },
      },
      result: { reason: DENIAL_REASON, status: "denied" },
    });
    expect(yield* showSession(bot, input.sessionId)).toMatchObject({
      state: "running",
    });
  });

/** A person adds the operator bot from the CLI; the confirmation shows its token once. */
const addBot = (root: string) =>
  Effect.map(
    runInteractionTestCli(root, [
      "principal",
      "add",
      "bot",
      "front-desk",
      "--role",
      "operator",
      "--yes",
    ]),
    (output) =>
      principalConfirmResultSchema.parse(interactionCliResult(output)),
  );

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "a bot lists Sessions, starts one, sends, reads and asks for a confirmation over the bot endpoint",
  () =>
    Effect.gen(function* () {
      const root =
        yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
          directory: "/tmp",
          prefix: "maia-bot-",
        });
      const { origin } = yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const added = yield* addBot(root);
      const botId = added.principalId;
      const bot = botClient(origin, added.token ?? "");
      const person = yield* personClient(root, origin);
      const passed: string[] = [];
      const tools = yield* bot.listTools;
      expect(tools).toEqual(
        expect.arrayContaining([
          "receipt_get",
          "session_create",
          "session_list",
          "session_start",
          "session_stop",
          "turn_send",
          "turn_show",
          "turn_wait",
        ]),
      );
      expect(tools).not.toContain("inbox_respond");

      const workspaceId = yield* listSessions(bot);
      passed.push("list");
      const started = yield* startSession(bot, person, { botId, workspaceId });
      passed.push("start");
      const turnId = yield* sendTurn(bot, person, { botId, ...started });
      passed.push("send");
      const turn = yield* answerOf(bot, turnId);
      expect(turn.state === "completed" ? turn.responseText : turn.state).toBe(
        fakeExecutorAnswer("codex-cli", PROMPT),
      );
      passed.push("read");
      const asked = yield* askForConfirmation(bot, person, {
        botId,
        ...started,
      });
      passed.push("confirmation");
      yield* readDenial(bot, person, { botId, ...started, ...asked });
      passed.push("denial");
      // The KPI: 6 of 6 recipe steps pass.
      expect(passed).toEqual(RECIPE);
    }).pipe(Effect.provide(interactionTestPlatform)),
  60_000,
);
