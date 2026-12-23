import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Deferred, Effect, Schedule, Semaphore } from "effect";
import { constVoid } from "effect/Function";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeApprovalService } from "../../../approval/index.js";
import {
  claimNextQueuedTurn,
  listSessionEvents,
  markTurnRunning,
  recordTurnCompaction,
  sendTurn,
  setTurnSignal,
  turnSendRequestDigest,
} from "../../../session/index.js";
import { makeSessionTestDatabase } from "../../../testing/database.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../../../testing/port-lease-database.js";
import { makeReadySession } from "../../../testing/ready-session.js";
import {
  BackgroundJobs,
  type ConversationWake,
  makeTurnSignalSink,
} from "../../conversation/index.js";
import {
  backgroundTasksChanged,
  compactBoundary,
  interruptedResult,
  loopInit,
  promptEcho,
  successResult,
  taskNotification,
  taskStarted,
  toolResultFrame,
} from "../testing/sdk-frames.js";

import {
  answeredQuestionInput,
  type ClaudeApprovals,
  claudeQuestionAsk,
  claudeToolAsk,
  ClaudeTurns,
} from "./turns.js";

let worktree = "";

beforeAll(async () => {
  worktree = await realpath(await mkdtemp(join(tmpdir(), "maia-claude-ask-")));
});

afterAll(async () => {
  await rm(worktree, { force: true, recursive: true });
});

/** A coding worker's guard over the Node's real approval store, mid-turn. */
const setup = (access: "read" | "write" = "write") => {
  const database = openPortLeaseDatabase();
  insertSession(database, "session_claude");
  const approvals = makeApprovalService({
    database,
    semaphore: Effect.runSync(Semaphore.make(1)),
  });
  const person: ClaudeApprovals = {
    ask: (request, signal) =>
      Effect.runPromise(approvals.ask(request), { signal }),
    sessionId: "session_claude",
    workspaceId: "workspace_ports",
  };
  const turns = new ClaudeTurns();
  turns.start({ requestId: "claude.turn.1", text: "go", turnId: "turn_1" });
  const guard = turns.guard({
    access,
    approvals: person,
    hardLinked: () => Effect.succeed(false),
    worktree,
  });
  const call = (
    tool: string,
    toolInput: Record<string, unknown>,
    signal = new AbortController().signal,
  ) =>
    guard(
      Object.fromEntries([
        ["cwd", worktree],
        ["hook_event_name", "PreToolUse"],
        ["session_id", "s"],
        ["tool_input", toolInput],
        ["tool_name", tool],
        ["tool_use_id", "t"],
        ["transcript_path", ""],
      ]) as Parameters<typeof guard>[0],
      undefined,
      { signal },
    );
  const pending = () =>
    Effect.runPromise(
      approvals.list({ limit: 10 }).pipe(
        Effect.flatMap(({ items: [first] }) =>
          first === undefined ? Effect.fail("none") : Effect.succeed(first),
        ),
        Effect.retry({ schedule: Schedule.spaced("5 millis"), times: 400 }),
      ),
    );
  return { approvals, call, pending, person, turns };
};

const outsideWrite = Object.fromEntries([
  ["content", "x"],
  ["file_path", "/tmp/maia-outside/note.txt"],
]);

describe("Claude coding worker approvals", () => {
  it("asks a person for a write outside the worktree and allows it once approved", async () => {
    const { approvals, call, pending } = setup();
    const decided = call("Write", outsideWrite);
    const approval = await pending();
    expect(approval).toMatchObject({
      executor: "claude-code",
      forSessionOffered: false,
      kind: "tool",
      reason: "The path is outside the Session worktree.",
      sessionId: "session_claude",
      turnId: "turn_1",
    });
    expect(approval.summary).toBe(
      `Write on ${realpathSync("/tmp")}/maia-outside/note.txt\n${JSON.stringify(outsideWrite, undefined, 2)}`,
    );
    await Effect.runPromise(
      approvals.respond("actor_local_user", {
        approvalId: approval.approvalId,
        commandId: "command_approve",
        decision: "approve",
        requestDigest: approval.requestDigest,
      }),
    );
    expect(await decided).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    });
  });

  it("names where a link really leads and refuses it when the link moves while a person decides", async () => {
    const outside = await realpath(
      await mkdtemp(join(tmpdir(), "maia-claude-outside-")),
    );
    await mkdir(join(outside, "first"));
    await mkdir(join(outside, "second"));
    await symlink(join(outside, "first"), join(worktree, "linked"));
    const { approvals, call, pending } = setup();
    const write = Object.fromEntries([
      ["content", "x"],
      ["file_path", "linked/note.txt"],
    ]);
    const decided = call("Write", write);
    const approval = await pending();
    expect(approval.summary.split("\n")[0]).toBe(
      `Write on ${join(outside, "first", "note.txt")}`,
    );
    await rm(join(worktree, "linked"));
    await symlink(join(outside, "second"), join(worktree, "linked"));
    await Effect.runPromise(
      approvals.respond("actor_local_user", {
        approvalId: approval.approvalId,
        commandId: "command_moved",
        decision: "approve",
        requestDigest: approval.requestDigest,
      }),
    );
    expect(JSON.stringify(await decided)).toContain("The path changed");
    await rm(join(worktree, "linked"));
    await rm(outside, { force: true, recursive: true });
  });

  it("denies with the person's reason", async () => {
    const { approvals, call, pending } = setup();
    const decided = call("Write", outsideWrite);
    const approval = await pending();
    await Effect.runPromise(
      approvals.respond("actor_local_user", {
        approvalId: approval.approvalId,
        commandId: "command_deny",
        decision: "deny",
        reason: "Stay in the worktree.",
        requestDigest: approval.requestDigest,
      }),
    );
    expect(JSON.stringify(await decided)).toContain("Stay in the worktree.");
  });

  it("never asks for a reading worker, Git metadata or an unavailable tool", async () => {
    const reading = setup("read");
    expect(
      JSON.stringify(
        await reading.call(
          "Read",
          Object.fromEntries([["file_path", "/etc/hosts"]]),
        ),
      ),
    ).toContain('"deny"');
    const coding = setup();
    const decisions = await Promise.all([
      coding.call(
        "Write",
        Object.fromEntries([
          ["content", "x"],
          ["file_path", "/tmp/r/.git/config"],
        ]),
      ),
      coding.call("WebFetch", { url: "https://example.com" }),
    ]);
    decisions.forEach((decision) => {
      expect(JSON.stringify(decision)).toContain('"deny"');
    });
    const listed = await Effect.runPromise(
      coding.approvals.list({ limit: 10, pendingOnly: false }),
    );
    expect(listed.items).toEqual([]);
  });

  it("answers AskUserQuestion with a person's reply", async () => {
    const { approvals, call, pending } = setup();
    const input = {
      questions: [
        {
          header: "Database",
          multiSelect: false,
          options: [
            { description: "", label: "Postgres" },
            { description: "", label: "SQLite" },
          ],
          question: "Which one?",
        },
      ],
    };
    const decided = call("AskUserQuestion", input);
    const approval = await pending();
    expect(approval).toMatchObject({
      kind: "question",
      summary: "Database\nWhich one?",
    });
    await Effect.runPromise(
      approvals.respond("actor_local_user", {
        answer: "SQLite",
        approvalId: approval.approvalId,
        commandId: "command_answer",
        decision: "answer",
        requestDigest: approval.requestDigest,
      }),
    );
    expect(await decided).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: {
          ...input,
          answers: Object.fromEntries([["Which one?", "SQLite"]]),
        },
      },
    });
  });

  it("shows the option Claude recommends first and marked, and answers in the same turn", async () => {
    const { approvals, call, pending } = setup();
    const input = {
      questions: [
        {
          header: "Database",
          multiSelect: false,
          options: [
            { description: "A file.", label: "SQLite" },
            { description: "A server.", label: "Postgres (Recommended)" },
          ],
          question: "Which one?",
        },
      ],
    };
    const decided = call("AskUserQuestion", input);
    const approval = await pending();
    expect(approval.questions?.[0]?.options).toEqual([
      {
        description: "A server.",
        label: "Postgres",
        optionId: "option_1",
        recommended: true,
      },
      { description: "A file.", label: "SQLite", optionId: "option_2" },
    ]);
    await Effect.runPromise(
      approvals.respond("actor_local_user", {
        answer: "Which one? Postgres",
        answers: [["Postgres"]],
        approvalId: approval.approvalId,
        commandId: "command_answer_recommended",
        decision: "answer",
        requestDigest: approval.requestDigest,
      }),
    );
    expect(await decided).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: "allow",
        updatedInput: {
          answers: Object.fromEntries([["Which one?", "Postgres"]]),
        },
      },
    });
  });

  it("denies and cancels the request when Claude abandons the call", async () => {
    const { approvals, call, pending } = setup();
    const aborted = new AbortController();
    const decided = call("Write", outsideWrite, aborted.signal);
    const approval = await pending();
    aborted.abort();
    expect(JSON.stringify(await decided)).toContain('"deny"');
    const shown = await Effect.runPromise(approvals.show(approval.approvalId));
    expect(shown.approval.status).toBe("cancelled");
  });
});

const askBase = {
  executor: "claude-code",
  sessionId: "session_01",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;
const question = {
  header: "Database",
  multiSelect: false,
  options: [
    { description: "", label: "Postgres" },
    { description: "", label: "SQLite" },
  ],
  question: "Which one?",
};

/** The command or file a Claude permission prompt names for the Project's tool rules. */
const subjectOf = (tool: string, target: string, toolInput: unknown) =>
  claudeToolAsk({ reason: "Asked.", target, tool, toolInput }, askBase).subject;

describe("Claude approval requests", () => {
  it("asks one single-choice question, with its options for a client that reads one", () => {
    expect(claudeQuestionAsk({ questions: [question] }, askBase)).toEqual({
      ask: {
        ...askBase,
        forSessionOffered: false,
        kind: "question",
        options: [
          { label: "Postgres", optionId: "option_1" },
          { label: "SQLite", optionId: "option_2" },
        ],
        questions: [
          {
            header: "Database",
            options: [
              { label: "Postgres", optionId: "option_1" },
              { label: "SQLite", optionId: "option_2" },
            ],
            question: "Which one?",
          },
        ],
        summary: "Database\nWhich one?",
      },
      texts: ["Which one?"],
    });
    expect(claudeQuestionAsk("not a question", askBase)).toBeUndefined();
  });

  it("drops an empty header, as it drops an empty description", () => {
    const asked = claudeQuestionAsk(
      { questions: [{ ...question, header: " " }] },
      askBase,
    );
    expect(asked?.ask.questions).toEqual([
      {
        options: [
          { label: "Postgres", optionId: "option_1" },
          { label: "SQLite", optionId: "option_2" },
        ],
        question: "Which one?",
      },
    ]);
    expect(asked?.ask.summary).toBe("Which one?");
  });

  it("asks up to four questions at once, with descriptions and multi-select (TP-11)", () => {
    const checks = {
      header: "Checks",
      multiSelect: true,
      options: [
        { description: "Static rules.", label: "Lint" },
        { description: "Unit and e2e.", label: "Tests" },
      ],
      question: "Which checks run?",
    };
    const asked = claudeQuestionAsk({ questions: [question, checks] }, askBase);
    expect(asked?.texts).toEqual(["Which one?", "Which checks run?"]);
    expect(asked?.ask.options).toBeUndefined();
    expect(asked?.ask.questions?.[1]).toEqual({
      header: "Checks",
      multiSelect: true,
      options: [
        { description: "Static rules.", label: "Lint", optionId: "option_1" },
        { description: "Unit and e2e.", label: "Tests", optionId: "option_2" },
      ],
      question: "Which checks run?",
    });
    expect(asked?.ask.summary).toBe(
      "Database\nWhich one?\n\nChecks\nWhich checks run?",
    );
    expect(
      claudeQuestionAsk(
        { questions: Array.from({ length: 5 }, () => question) },
        askBase,
      ),
    ).toBeUndefined();
    expect(claudeQuestionAsk({ questions: [] }, askBase)).toBeUndefined();
    expect(
      answeredQuestionInput(
        { questions: [] },
        ["Which one?", "Which checks run?"],
        {
          answer: "Which one? SQLite\nWhich checks run? Lint, Tests",
          answers: [["SQLite"], ["Lint", "Tests"]],
          decision: "answer",
        },
      ),
    ).toEqual({
      answers: Object.fromEntries([
        ["Which one?", "SQLite"],
        ["Which checks run?", "Lint, Tests"],
      ]),
      questions: [],
    });
  });

  it("names the Bash command or the edited file a Project's tool rules match", () => {
    expect(subjectOf("Bash", "Bash", { command: "pnpm publish" })).toEqual({
      command: "pnpm publish",
      kind: "command",
    });
    expect(
      subjectOf(
        "Edit",
        "/tmp/real/x",
        Object.fromEntries([["file_path", "x"]]),
      ),
    ).toEqual({
      kind: "file_change",
      paths: ["/tmp/real/x"],
    });
    expect(
      subjectOf(
        "Read",
        "/tmp/real/x",
        Object.fromEntries([["file_path", "x"]]),
      ),
    ).toBeUndefined();
    expect(subjectOf("Bash", "Bash", { command: 1 })).toBeUndefined();
  });

  it("names the file an edit's input names when Claude Code blocks no path", () => {
    expect(
      subjectOf(
        "Write",
        "Write",
        Object.fromEntries([["file_path", "/w/a.ts"]]),
      ),
    ).toEqual({ kind: "file_change", paths: ["/w/a.ts"] });
    expect(
      subjectOf(
        "NotebookEdit",
        "NotebookEdit",
        Object.fromEntries([["notebook_path", "/w/n.ipynb"]]),
      ),
    ).toEqual({ kind: "file_change", paths: ["/w/n.ipynb"] });
    expect(
      subjectOf("Edit", "Edit", Object.fromEntries([["file_path", 1]])),
    ).toBeUndefined();
  });

  it("shows a tool call whole and answers only with a person's answer", () => {
    expect(
      claudeToolAsk(
        {
          reason: "Outside.",
          target: "/tmp/real/x",
          tool: "Write",
          toolInput: { content: "x" },
        },
        askBase,
      ).summary,
    ).toBe('Write on /tmp/real/x\n{\n  "content": "x"\n}');
    expect(
      claudeToolAsk(
        {
          reason: "Claude Code asked for permission.",
          target: "Bash",
          tool: "Bash",
          toolInput: { command: "ls" },
        },
        askBase,
      ).summary,
    ).toBe('Bash\n{\n  "command": "ls"\n}');
    expect(
      answeredQuestionInput({ questions: [] }, ["Which one?"], {
        decision: "deny",
        reason: "No.",
      }),
    ).toBeUndefined();
    expect(
      answeredQuestionInput({ questions: [] }, ["Which one?"], {
        answer: "SQLite",
        decision: "answer",
      }),
    ).toEqual({
      answers: Object.fromEntries([["Which one?", "SQLite"]]),
      questions: [],
    });
  });
});

const prompt = (
  turns: ClaudeTurns,
  person: ClaudeApprovals | undefined,
  call: { readonly input: Record<string, unknown>; readonly tool: string },
) =>
  turns.permissionPrompt(person)(call.tool, call.input, {
    requestId: "request_1",
    signal: new AbortController().signal,
    toolUseID: "t",
  });

describe("Claude host-authority permission prompts", () => {
  it("puts what Claude would ask its user on Maia's approval path, and runs it once approved", async () => {
    const { approvals, pending, person, turns } = setup();
    const decided = prompt(turns, person, {
      input: { command: "ls" },
      tool: "Bash",
    });
    const approval = await pending();
    expect(approval).toMatchObject({
      executor: "claude-code",
      kind: "tool",
      sessionId: "session_claude",
      turnId: "turn_1",
    });
    await Effect.runPromise(
      approvals.respond("actor_local_user", {
        approvalId: approval.approvalId,
        commandId: "command_approve",
        decision: "approve",
        requestDigest: approval.requestDigest,
      }),
    );
    expect(await decided).toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
    });
  });

  it("denies when the person denies", async () => {
    const { approvals, pending, person, turns } = setup();
    const decided = prompt(turns, person, {
      input: { command: "rm -rf x" },
      tool: "Bash",
    });
    const approval = await pending();
    await Effect.runPromise(
      approvals.respond("actor_local_user", {
        approvalId: approval.approvalId,
        commandId: "command_deny",
        decision: "deny",
        requestDigest: approval.requestDigest,
      }),
    );
    expect(await decided).toMatchObject({ behavior: "deny" });
  });

  it("denies at once when no one can be asked, so no prompt waits for nobody", async () => {
    const { turns } = setup();
    expect(
      await prompt(turns, undefined, {
        input: { command: "ls" },
        tool: "Bash",
      }),
    ).toEqual({
      behavior: "deny",
      message:
        "Maia has no person to ask for this call right now, so it is refused.",
    });
    // A coding worker's callback has no person: it refuses a question as well.
    expect(
      await prompt(turns, undefined, {
        input: { questions: [] },
        tool: "AskUserQuestion",
      }),
    ).toMatchObject({ behavior: "deny" });
    const idle = new ClaudeTurns();
    expect(
      await prompt(idle, setup().person, {
        input: { command: "ls" },
        tool: "Bash",
      }),
    ).toMatchObject({ behavior: "deny" });
  });
});

/** A question's options, each with an empty description as Claude sends it. */
const options = (...labels: readonly string[]) =>
  labels.map((label) => ({ description: "", label }));

/** The input Claude runs AskUserQuestion with, from the guard's hook output or the permission callback. */
const updatedInputOf = (decided: unknown) =>
  (
    decided as {
      hookSpecificOutput?: { updatedInput?: unknown };
      updatedInput?: unknown;
    }
  ).hookSpecificOutput?.updatedInput ??
  (decided as { updatedInput?: unknown }).updatedInput;

describe("Claude questions on either path", () => {
  const input = {
    questions: [
      {
        header: "Database",
        multiSelect: false,
        options: options("Postgres", "SQLite"),
        question: "Which one?",
      },
      {
        header: "Port",
        multiSelect: false,
        options: options("3000", "4000"),
        question: "Which port?",
      },
      {
        header: "Checks",
        multiSelect: true,
        options: options("Lint", "Tests"),
        question: "Which checks run?",
      },
    ],
  };

  it.each([
    [
      "a coding worker",
      (ask: ReturnType<typeof setup>) => ask.call("AskUserQuestion", input),
    ],
    [
      "a host-authority Session",
      (ask: ReturnType<typeof setup>) =>
        prompt(ask.turns, ask.person, { input, tool: "AskUserQuestion" }),
    ],
  ])(
    "answers each question of one request, in a person's own words or with several options, on %s",
    async (_, ask) => {
      const asking = setup();
      const decided = ask(asking);
      const approval = await asking.pending();
      expect(approval.questions).toMatchObject([
        { header: "Database" },
        { header: "Port" },
        { header: "Checks", multiSelect: true },
      ]);
      await Effect.runPromise(
        asking.approvals.respond("actor_local_user", {
          answer:
            "Which one?\nSQLite\n\nWhich port?\n8080\n\nWhich checks run?\nTests, Fuzz",
          answers: [["SQLite"], ["8080"], ["Tests", "Fuzz"]],
          approvalId: approval.approvalId,
          commandId: "command_answers",
          decision: "answer",
          requestDigest: approval.requestDigest,
        }),
      );
      expect(updatedInputOf(await decided)).toEqual({
        ...input,
        answers: Object.fromEntries([
          ["Which one?", "SQLite"],
          ["Which port?", "8080"],
          ["Which checks run?", "Tests, Fuzz"],
        ]),
      });
    },
  );
});

const REQUEST = "claude.turn.1";

/** A running turn, with a way to read what its prompt queue holds. */
const steerable = () => {
  const turns = new ClaudeTurns();
  const deferred = turns.start({
    requestId: REQUEST,
    text: "first",
    turnId: "turn_1",
  });
  if (deferred === undefined) throw new Error("No turn started.");
  const feed = (...messages: readonly SDKMessage[]) => {
    messages.forEach((message) => {
      turns.observe(message);
    });
  };
  const queued = async (count: number) => {
    const iterator = turns.prompts[Symbol.asyncIterator]();
    const taken = await Promise.all(
      Array.from({ length: count }, () => iterator.next()),
    );
    return taken.map((turn) =>
      turn.done === true ? undefined : turn.value.message.content,
    );
  };
  return { deferred, feed, queued, turns };
};

describe("Claude native steer", () => {
  it("queues the message into the running turn, which settles once with the steered answer", async () => {
    const { deferred, feed, queued, turns } = steerable();
    feed(promptEcho("first"), toolResultFrame);
    expect(turns.steer(REQUEST, "second")).toBe(true);
    expect(await queued(2)).toEqual(["first", "second"]);
    feed(promptEcho("second"));
    expect(Deferred.isDoneUnsafe(deferred)).toBe(false);
    feed(successResult("SECOND", 20));
    expect(await Effect.runPromise(Deferred.await(deferred))).toMatchObject({
      responseText: "SECOND",
      tokenUsage: { inputTokens: 20 },
    });
    expect(turns.steer(REQUEST, "third")).toBe(false);
  });

  it("waits for the loop that answers a steer that came after the model finished", async () => {
    const { deferred, feed, turns } = steerable();
    feed(promptEcho("first"));
    expect(turns.steer(REQUEST, "second")).toBe(true);
    feed(successResult("FIRST", 10));
    expect(Deferred.isDoneUnsafe(deferred)).toBe(false);
    feed(promptEcho("second"), successResult("SECOND", 20));
    expect(await Effect.runPromise(Deferred.await(deferred))).toMatchObject({
      responseText: "SECOND",
      tokenUsage: { inputTokens: 20 },
    });
  });

  it("owes one echo per steer, in the order Claude takes the messages", async () => {
    const { deferred, feed, turns } = steerable();
    expect(turns.steer(REQUEST, "second")).toBe(true);
    expect(turns.steer(REQUEST, "third")).toBe(true);
    feed(promptEcho("first"), promptEcho("second"), successResult("MID", 10));
    expect(Deferred.isDoneUnsafe(deferred)).toBe(false);
    feed(promptEcho("third"), successResult("LAST", 20));
    expect(await Effect.runPromise(Deferred.await(deferred))).toMatchObject({
      responseText: "LAST",
    });
  });

  it("settles on the first result when no message was steered, echoed or not", async () => {
    const [echoed, silent] = [steerable(), steerable()];
    echoed.feed(promptEcho("first"), successResult("ONE", 10));
    silent.feed(successResult("TWO", 10));
    expect(
      await Promise.all(
        [echoed, silent].map(({ deferred }) =>
          Effect.runPromise(Deferred.await(deferred)),
        ),
      ),
    ).toMatchObject([{ responseText: "ONE" }, { responseText: "TWO" }]);
  });

  it("refuses a steer for a settled turn, another request or an interrupted turn", () => {
    const { feed, turns } = steerable();
    expect(turns.steer("claude.turn.other", "second")).toBe(false);
    expect(turns.markInterrupted(REQUEST)).toBe(true);
    expect(turns.steer(REQUEST, "second")).toBe(false);
    feed(successResult("DONE", 10));
    expect(turns.steer(REQUEST, "third")).toBe(false);
    expect(new ClaudeTurns().steer(REQUEST, "idle")).toBe(false);
  });

  it("settles an interrupted turn at once, even with a steer still owed", async () => {
    const { deferred, feed, turns } = steerable();
    expect(turns.steer(REQUEST, "second")).toBe(true);
    expect(turns.markInterrupted(REQUEST)).toBe(true);
    feed(interruptedResult);
    expect(Deferred.isDoneUnsafe(deferred)).toBe(true);
    expect(
      await Effect.runPromise(Effect.flip(Deferred.await(deferred))),
    ).toMatchObject({
      message: "The Claude turn was interrupted.",
    });
  });

  it("keeps a steer left by an interrupted turn from settling the next turn", async () => {
    const { feed, turns } = steerable();
    feed(promptEcho("first"));
    expect(turns.steer(REQUEST, "second")).toBe(true);
    expect(turns.markInterrupted(REQUEST)).toBe(true);
    feed(interruptedResult);
    const next = turns.start({
      requestId: "claude.turn.2",
      text: "third",
      turnId: "turn_2",
    });
    if (next === undefined) throw new Error("No second turn started.");
    feed(promptEcho("second"), successResult("SECOND", 10));
    expect(Deferred.isDoneUnsafe(next)).toBe(false);
    feed(promptEcho("third"), successResult("THIRD", 20));
    expect(await Effect.runPromise(Deferred.await(next))).toMatchObject({
      responseText: "THIRD",
    });
  });

  it("records an echo as a user message, never as a tool result", () => {
    const { turns } = steerable();
    turns.observe(promptEcho("first"));
    turns.observe(toolResultFrame);
    expect(turns.activity.snapshot().lastEventKind).toBe("tool_result");
    turns.observe(promptEcho("second"));
    expect(turns.activity.snapshot().lastEventKind).toBe("user:replay");
  });
});

/** A conversation whose first turn ended, and the wakes it reports. */
const idleConversation = () => {
  const wakes: ConversationWake[] = [];
  const turns = new ClaudeTurns(undefined, undefined, {
    wakes: (wake) => {
      wakes.push(wake);
    },
  });
  turns.start({ requestId: "claude.turn.1", text: "first", turnId: "turn_1" });
  const feed = (...messages: readonly SDKMessage[]) => {
    messages.forEach((message) => {
      turns.observe(message);
    });
  };
  feed(
    loopInit("loop-first"),
    promptEcho("first"),
    successResult("STARTED", 5),
  );
  return { feed, turns, wakes };
};

const settledText = (
  deferred: ReturnType<ClaudeTurns["start"]>,
): Promise<string> =>
  deferred === undefined
    ? Promise.reject(new Error("No turn."))
    : Effect.runPromise(Deferred.await(deferred)).then(
        ({ responseText }) => responseText,
      );

describe("Claude background wake", () => {
  it("reports the loop Claude starts after its task ended as one wake, which a turn adopts", async () => {
    const { feed, turns, wakes } = idleConversation();
    feed(taskNotification("task_1"), loopInit("loop-1"));
    expect(wakes).toEqual([
      {
        adopted: true,
        jobIds: ["task_1"],
        key: "claude:loop-1",
        text: expect.stringContaining("Task task_1: completed"),
      },
    ]);
    expect(wakes[0]?.text.startsWith("[Maia background wake]")).toBe(true);
    expect(turns.unadoptedLoop()).toBeDefined();
    // A person's turn waits while that loop runs.
    expect(
      turns.start({ requestId: "claude.turn.x", text: "x", turnId: "turn_x" }),
    ).toBeUndefined();
    const adopted = turns.start({
      adopt: "claude:loop-1",
      requestId: "claude.turn.2",
      text: wakes[0]?.text ?? "",
      turnId: "turn_wake",
    });
    expect(turns.unadoptedLoop()).toBeUndefined();
    expect(turns.steer("claude.turn.2", "more")).toBe(true);
    feed(promptEcho("more"), successResult("WAKE-RESULT", 7));
    expect(await settledText(adopted)).toBe("WAKE-RESULT");
  });

  it("gives a wake turn the loop's answer when the loop ended before the turn ran", async () => {
    const { feed, turns, wakes } = idleConversation();
    feed(
      taskNotification("task_1"),
      taskNotification("task_2"),
      loopInit("loop-1"),
      successResult("BOTH-DONE", 7),
    );
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.text).toContain("Task task_2: completed");
    expect(turns.unadoptedLoop()).toBeUndefined();
    const adopted = turns.start({
      adopt: "claude:loop-1",
      requestId: "claude.turn.2",
      text: "wake",
      turnId: "turn_wake",
    });
    expect(await settledText(adopted)).toBe("BOTH-DONE");
    // The next turn runs as before.
    const next = turns.start({
      requestId: "claude.turn.3",
      text: "next",
      turnId: "turn_3",
    });
    feed(loopInit("loop-3"), promptEcho("next"), successResult("NEXT", 3));
    expect(await settledText(next)).toBe("NEXT");
    expect(wakes).toHaveLength(1);
  });

  it("reports no wake for a task its running turn answers, an ambient task or a loop without a task", () => {
    const wakes: ConversationWake[] = [];
    const turns = new ClaudeTurns(undefined, undefined, {
      wakes: (wake) => {
        wakes.push(wake);
      },
    });
    turns.start({
      requestId: "claude.turn.1",
      text: "first",
      turnId: "turn_1",
    });
    turns.observe(loopInit("loop-first"));
    turns.observe(promptEcho("first"));
    turns.observe(taskNotification("task_in_turn"));
    turns.observe(successResult("DONE", 5));
    turns.observe(loopInit("loop-without-task"));
    turns.observe(taskNotification("task_ambient", { ambient: true }));
    turns.observe(loopInit("loop-ambient"));
    expect(wakes).toEqual([]);
    expect(turns.unadoptedLoop()).toBeUndefined();
  });

  it("sends the wake's text when the loop it names is gone", async () => {
    const turns = new ClaudeTurns();
    const deferred = turns.start({
      adopt: "claude:before-restart",
      requestId: "claude.turn.1",
      text: "wake",
      turnId: "turn_wake",
    });
    const iterator = turns.prompts[Symbol.asyncIterator]();
    const sent = await iterator.next();
    expect(sent.done === true ? undefined : sent.value.message.content).toBe(
      "wake",
    );
    turns.observe(promptEcho("wake"));
    turns.observe(successResult("ANSWERED", 3));
    expect(await settledText(deferred)).toBe("ANSWERED");
  });
});

/** A conversation whose jobs a tracker records, and the wakes it reports. */
const trackedConversation = () => {
  const wakes: ConversationWake[] = [];
  const jobs = new BackgroundJobs(constVoid);
  const turns = new ClaudeTurns(undefined, undefined, {
    background: jobs.sink,
    wakes: (wake) => {
      wakes.push(wake);
    },
  });
  const feed = (...messages: readonly SDKMessage[]) => {
    messages.forEach((message) => {
      turns.observe(message);
    });
  };
  turns.start({ requestId: "claude.turn.1", text: "first", turnId: "turn_1" });
  feed(loopInit("loop-first"), promptEcho("first"));
  return { feed, jobs, turns, wakes };
};

const states = (jobs: BackgroundJobs) =>
  jobs.list().map(({ id, kind, state }) => `${id}:${kind}:${state}`);

describe("Claude background jobs", () => {
  it("tracks a background task from its start to its end and holds it for the wake that reports it", () => {
    const { feed, jobs, wakes } = trackedConversation();
    feed(
      taskStarted("task_shell"),
      taskStarted("task_fg", { backgrounded: false }),
      backgroundTasksChanged([
        {
          description: "sleep 30",
          taskId: "task_shell",
          taskType: "local_bash",
        },
        {
          description: "watch CI",
          taskId: "task_watch",
          taskType: "monitor_mcp",
        },
        {
          ambient: true,
          description: "index",
          taskId: "task_ambient",
          taskType: "local_agent",
        },
      ]),
      successResult("STARTED", 5),
    );
    expect(states(jobs)).toEqual([
      "task_shell:shell:running",
      "task_watch:monitor:running",
    ]);
    feed(taskNotification("task_shell"));
    expect(jobs.find("task_shell")).toMatchObject({
      held: true,
      state: "completed",
    });
    feed(loopInit("loop-wake"));
    expect(wakes).toEqual([
      expect.objectContaining({
        jobIds: ["task_shell"],
        key: "claude:loop-wake",
      }),
    ]);
    expect(jobs.held()).toEqual(["task_shell", "task_watch"]);
  });

  it("releases a task whose end a running turn read, or whose notice a prompt took", () => {
    const { feed, jobs, turns } = trackedConversation();
    feed(taskStarted("task_a"), taskStarted("task_b"));
    feed(taskNotification("task_a"));
    expect(jobs.find("task_a")).toMatchObject({ held: false });
    feed(successResult("DONE", 5), taskNotification("task_b"));
    expect(jobs.held()).toEqual(["task_b"]);
    turns.start({ requestId: "claude.turn.2", text: "next", turnId: "turn_2" });
    expect(jobs.held()).toEqual([]);
  });
});

const compactedAt = "2026-12-08T04:33:00.000Z";
const compactingStatus = JSON.parse(
  '{"session_id":"session_fixture","status":"compacting","subtype":"status","type":"system","uuid":"00000000-0000-4000-8000-000000000004"}',
) as SDKMessage;

/** A ready Session with its first turn running, as a dispatch leaves it. */
const runningTurn = (database: DatabaseSync) => {
  const sessionId = makeReadySession(database);
  const parameters = {
    commandId: "command_turn_compacted",
    expectedRevision: "3",
    input: { text: "Continue the work.", type: "text" },
    sessionId,
  } as const;
  const { turn } = sendTurn(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    compactedAt,
  );
  claimNextQueuedTurn(database, sessionId, compactedAt);
  markTurnRunning(
    database,
    { runtimeTurnId: "runtime_compacted", turnId: turn.id },
    compactedAt,
  );
  return { sessionId, turnId: turn.id };
};

/**
 * Claude's turns over the sink an activation builds, writing to the
 * database, and the compaction write each boundary makes.
 */
const claudeTurns = async (database: DatabaseSync) => {
  const written = Deferred.makeUnsafe<boolean>();
  const sink = await Effect.runPromise(
    makeTurnSignalSink({
      onCompacted: (input) =>
        Effect.sync(() =>
          recordTurnCompaction(database, input, compactedAt),
        ).pipe(
          Effect.flatMap((recorded) => Deferred.succeed(written, recorded)),
        ),
      onSignal: (input) =>
        Effect.sync(() => setTurnSignal(database, input, compactedAt)),
    }),
  );
  return { turns: new ClaudeTurns(undefined, sink), written };
};

const compactions = (database: DatabaseSync, sessionId: string) =>
  listSessionEvents(database, {
    afterSessionCursor: "0",
    limit: 32,
    sessionId,
  })
    .items.filter((event) => event.eventType === "turn.compacted")
    .map(({ payload }) => payload);

describe("a Claude compaction", () => {
  it.each([
    {
      expected: { tokensAfter: 63_000, tokensBefore: 274_000, trigger: "auto" },
      metadata: [
        ["post_tokens", 63_000],
        ["pre_tokens", 274_000],
        ["trigger", "auto"],
      ],
      name: "an automatic compaction with both counts",
      text: "go",
    },
    {
      expected: { tokensBefore: 120_000, trigger: "manual" },
      metadata: [
        ["pre_tokens", 120_000],
        ["trigger", "manual"],
      ],
      name: "a manual compaction with the count before",
      text: "/compact",
    },
  ] as const)(
    "records $name as one turn.compacted event",
    async ({ expected, metadata, text }) => {
      const database = makeSessionTestDatabase();
      try {
        const { sessionId, turnId } = runningTurn(database);
        const { turns, written } = await claudeTurns(database);
        turns.start({ requestId: "claude.turn.1", text, turnId });
        turns.observe(compactingStatus);
        turns.observe(compactBoundary(metadata));
        expect(await Effect.runPromise(Deferred.await(written))).toBe(true);
        expect(compactions(database, sessionId)).toEqual([
          { ...expected, turnId },
        ]);
      } finally {
        database.close();
      }
    },
  );
});
