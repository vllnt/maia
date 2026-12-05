import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { makeConfirmLatch } from "../../host";
import {
  type CommandNode,
  commandNodePage,
  sentOf,
  SESSION,
  VALID_UNTIL,
} from "../../testing/session-command-fixtures";

import {
  type Asked,
  cancelled,
  confirmOf,
  confirmStep,
  IDLE,
  keptOf,
  type Run,
  type RunContext,
  runProgram,
  startedOf,
} from "./live";
import type { CommandPreview } from "./map";

type Page = ReturnType<typeof commandNodePage>;

/** A run's context that records each settled step and each follow-up. */
const recorded = (request: Asked, stands = true) => {
  const steps: Omit<Run, "attempt">[] = [];
  const calls: string[] = [];
  const context: RunContext = {
    attempt: 1,
    onConfirmed: () => {
      calls.push("lists read again");
    },
    request: {
      ...request,
      onDone: () => {
        calls.push("draft emptied");
      },
    },
    settle: (next) => {
      steps.push(next);
    },
    stands: () => stands,
  };
  return {
    calls,
    context,
    statuses: () => steps.map(({ view }) => view.status),
    steps,
  };
};

const runOn = (page: Page, program: Effect.Effect<void, never, Connection>) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

const ask = (name: string, text?: string): Asked => ({
  name,
  sessionId: SESSION,
  ...(text === undefined ? {} : { text }),
});

const start = async (asked: Asked, node: CommandNode = {}, stands = true) => {
  const page = commandNodePage(node);
  const record = recorded(asked, stands);
  await runOn(page, runProgram(record.context));
  return { page, ...record };
};

describe("runProgram", () => {
  it("waits for the person's Run on a mutating command, with what it does", async () => {
    const { calls, page, steps } = await start(ask("compact", "keep tests"));
    expect(steps.at(-1)?.view).toMatchObject({
      does: expect.stringMatching(/summarizes the conversation/u),
      line: "/compact keep tests",
      status: "ready",
    });
    expect(sentOf(page, "session.command.confirm")).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("confirms a command that reads at once, empties the draft and reads the lists again", async () => {
    const { calls, page, statuses } = await start(ask("review"));
    expect(statuses()).toEqual(["confirming", "done"]);
    expect(sentOf(page, "session.command.confirm")).toHaveLength(1);
    expect(calls).toEqual(["draft emptied", "lists read again"]);
  });

  it("follows the class the preview names over the list's", async () => {
    const reads = await start(ask("compact"), {
      classes: { compact: "read-only" },
    });
    expect(reads.statuses()).toEqual(["confirming", "done"]);
    const asks = await start(ask("review"), {
      classes: { review: "mutating" },
    });
    expect(asks.statuses()).toEqual(["ready"]);
    expect(sentOf(asks.page, "session.command.confirm")).toEqual([]);
  });

  it("confirms nothing for an attempt a cancel dropped", async () => {
    const { page, steps } = await start(ask("review"), {}, false);
    expect(steps).toEqual([]);
    expect(sentOf(page, "session.command.confirm")).toEqual([]);
  });

  it("says a refused preview in plain words and sends nothing more", async () => {
    const { page, steps } = await start(ask("login"), {
      previewFails: {
        code: "session_command_refused",
        message: "The command /login is refused: use connection.login.start.",
      },
    });
    expect(steps.at(-1)?.view).toEqual({
      line: "/login",
      sessionId: SESSION,
      status: "failed",
      text: "This Session's executor does not take that command now.",
    });
    expect(sentOf(page, "session.command.confirm")).toEqual([]);
  });
});

const PREVIEW: CommandPreview = {
  class: "mutating",
  command: "compact",
  commandId: "command_preview",
  expectedRevision: "9",
  inputDigest: "a".repeat(64),
  method: "session.command.preview",
  proof: "b".repeat(43),
  sessionId: SESSION,
  validUntil: VALID_UNTIL,
};

const READY: Run = {
  attempt: 1,
  preview: PREVIEW,
  request: ask("compact"),
  view: {
    does: "It summarizes.",
    line: "/compact",
    sessionId: SESSION,
    status: "ready",
  },
};

describe("confirmStep", () => {
  it("settles an offer that ran out as expired, sends nothing and keeps the draft", async () => {
    const page = commandNodePage();
    const { calls, context, steps } = recorded(ask("compact"));
    await Effect.runPromise(
      Effect.andThen(
        TestClock.setTime(Date.parse(VALID_UNTIL)),
        confirmStep(context, PREVIEW),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestClock.layer(),
            Layer.succeed(Connection, makeConnection(page.platform)),
          ),
        ),
      ),
    );
    expect(steps.map(({ view }) => view.status)).toEqual(["expired"]);
    expect(sentOf(page, "session.command.confirm")).toEqual([]);
    expect(calls).toEqual([]);
  });

  it.each(["conflict", "storage_conflict"])(
    "offers to ask again after a %s on confirm, keeping the draft",
    async (code) => {
      const page = commandNodePage({
        confirmFails: { code, message: "The Session moved on." },
      });
      const { calls, context, steps } = recorded(ask("compact"));
      await runOn(page, confirmStep(context, PREVIEW));
      expect(steps.at(-1)).toMatchObject({
        preview: PREVIEW,
        view: { status: "expired" },
      });
      expect(calls).toEqual([]);
    },
  );
});

/** A fresh recorded context for whichever attempt asks. */
const contextOf = (_attempt: number, request: Asked) =>
  recorded({ ...request, sessionId: SESSION }).context;

describe("confirmOf", () => {
  it("lets one confirmation through for two presses on the same offer", () => {
    const latch = makeConfirmLatch();
    expect(confirmOf(READY, latch, contextOf)?.next.view.status).toBe(
      "confirming",
    );
    expect(confirmOf(READY, latch, contextOf)).toBeUndefined();
    latch.open();
    expect(confirmOf(READY, latch, contextOf)).toBeDefined();
  });

  it("confirms nothing before an offer is ready", () => {
    expect(confirmOf(IDLE, makeConfirmLatch(), contextOf)).toBeUndefined();
  });
});

describe("startedOf", () => {
  it("starts a new attempt, except while a run is on its way", () => {
    expect(startedOf(IDLE, ask("compact"))).toMatchObject({
      attempt: 1,
      view: { line: "/compact", status: "previewing" },
    });
    expect(startedOf(READY, ask("compact"))?.attempt).toBe(2);
    const asking = startedOf(IDLE, ask("compact")) ?? IDLE;
    expect(startedOf(asking, ask("compact"))).toBeUndefined();
    const sending: Run = {
      ...READY,
      view: { line: "/compact", sessionId: SESSION, status: "confirming" },
    };
    expect(startedOf(sending, ask("review"))).toBeUndefined();
  });
});

const LISTS = new Map([[SESSION, { entries: [], executor: "Claude Code" }]]);

describe("keptOf", () => {
  it("keeps the last good lists through any state but a ready read", () => {
    const kept = keptOf(
      { lists: new Map() },
      { status: "ready", value: LISTS },
    );
    expect(kept.lists.get(SESSION)?.executor).toBe("Claude Code");
    expect(keptOf(kept, { status: "loading" })).toBe(kept);
    expect(keptOf(kept, { fault: "offline", status: "failed" })).toBe(kept);
    expect(keptOf(kept, { status: "ready", value: LISTS })).toBe(kept);
  });

  it("keeps a Session's list when a newer read leaves it out", () => {
    const kept = keptOf(
      { lists: new Map() },
      { status: "ready", value: LISTS },
    );
    const other = new Map([
      ["session_two", { entries: [], executor: "Codex CLI" }],
    ]);
    const next = keptOf(kept, { status: "ready", value: other });
    expect([...next.lists.keys()]).toEqual([SESSION, "session_two"]);
  });
});

describe("cancelled", () => {
  it("drops the attempt, except a command on its way", () => {
    expect(cancelled(READY)).toEqual({ attempt: 2, view: { status: "idle" } });
    const sending: Run = {
      ...READY,
      view: { line: "/compact", sessionId: SESSION, status: "confirming" },
    };
    expect(cancelled(sending)).toBe(sending);
  });
});
