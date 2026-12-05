import { describe, expect, it } from "vitest";

import { type Command, type CommandState, makeConfirmLatch } from "../../host";
import type { CommandRun } from "../../preview-shell/chat-tools";
import { SESSION, VALID_UNTIL } from "../../testing/session-command-fixtures";

import { type Asked, commandControls, runOf } from "./controls";
import type { CommandPreview } from "./map";
import type { Confirmed } from "./programs";

const ASKED: Asked = {
  name: "compact",
  sessionId: SESSION,
  text: "keep tests",
};

const offer = (kind: CommandPreview["class"]): CommandPreview => ({
  class: kind,
  command: "compact",
  commandId: "command_preview",
  expectedRevision: "9",
  inputDigest: "a".repeat(64),
  method: "session.command.preview",
  proof: "b".repeat(43),
  sessionId: SESSION,
  validUntil: VALID_UNTIL,
});

const IDLE = { status: "idle" } as const;
const RUNNING = { status: "running" } as const;
const AT = { line: "/compact keep tests", sessionId: SESSION };

describe("runOf", () => {
  it("shows nothing before an ask, or once both steps are idle", () => {
    expect(runOf(undefined, RUNNING, IDLE)).toEqual(IDLE);
    expect(runOf(ASKED, IDLE, IDLE)).toEqual(IDLE);
  });

  it("asks, then waits for Run on a mutating command with what it does", () => {
    expect(runOf(ASKED, RUNNING, IDLE)).toEqual({
      ...AT,
      status: "previewing",
    });
    expect(
      runOf(ASKED, { status: "done", value: offer("mutating") }, IDLE),
    ).toEqual({
      ...AT,
      does: expect.stringMatching(/summarizes the conversation/u),
      status: "ready",
    });
  });

  it("follows the preview's class: one that reads shows confirming at once", () => {
    expect(
      runOf(ASKED, { status: "done", value: offer("read-only") }, IDLE),
    ).toEqual({ ...AT, status: "confirming" });
  });

  it("says each answer to the confirmation over the preview's", () => {
    const ready = { status: "done", value: offer("mutating") } as const;
    expect(runOf(ASKED, ready, RUNNING)).toEqual({
      ...AT,
      status: "confirming",
    });
    expect(runOf(ASKED, ready, { status: "done", value: "sent" })).toEqual({
      ...AT,
      status: "done",
    });
    expect(runOf(ASKED, ready, { status: "done", value: "expired" })).toEqual({
      ...AT,
      status: "expired",
    });
    expect(
      runOf(ASKED, ready, { status: "done", value: "unanswered" }),
    ).toEqual({ ...AT, status: "unanswered" });
    expect(runOf(ASKED, ready, { status: "failed", text: "No." })).toEqual({
      ...AT,
      status: "failed",
      text: "No.",
    });
    expect(runOf(ASKED, { status: "failed", text: "No." }, IDLE)).toEqual({
      ...AT,
      status: "failed",
      text: "No.",
    });
  });
});

/**
 * A command that records its runs, as `useCommand` runs them: `answer`
 * gives a run's value to its `onDone` unless a later run or a reset came
 * first. Its state stays where the test puts it, as the page's does until
 * it renders again.
 */
const fakeCommand = <TValue>(state: CommandState<TValue>) => {
  const runs: { readonly answer: (value: TValue) => void }[] = [];
  let last = 0;
  let resets = 0;
  const command: Command<TValue> = {
    reset: () => {
      last += 1;
      resets += 1;
    },
    run: (_program, onDone) => {
      last += 1;
      const mine = last;
      runs.push({
        answer: (value) => {
          if (mine === last) onDone?.(value);
        },
      });
    },
    state,
  };
  return { command, resets: () => resets, runs };
};

/** The presses over a run the page shows as `shown`, with fresh latches unless the test passes its own. */
const controlsOf = (
  shown: CommandRun,
  states: {
    readonly confirm?: CommandState<Confirmed>;
    readonly preview?: CommandState<CommandPreview>;
  } = {},
) => {
  const preview = fakeCommand<CommandPreview>(states.preview ?? IDLE);
  const confirm = fakeCommand<Confirmed>(states.confirm ?? IDLE);
  const asks: Asked[] = [];
  const parts = {
    asked: ASKED,
    confirm: confirm.command,
    latch: makeConfirmLatch(),
    onConfirmed: () => {
      // The lists read again: nothing to see here.
    },
    preview: preview.command,
    setAsked: (asked: Asked) => {
      asks.push(asked);
    },
    starts: makeConfirmLatch(),
  };
  return { asks, confirm, controls: commandControls(parts, shown), preview };
};

const READY_STATE = { status: "done", value: offer("mutating") } as const;
const READY = runOf(ASKED, READY_STATE, IDLE);

describe("commandControls", () => {
  it("sends one preview for two starts before the page renders", () => {
    const { controls, preview } = controlsOf(IDLE);
    controls.start(ASKED);
    controls.start(ASKED);
    expect(preview.runs).toHaveLength(1);
  });

  it("sends one confirmation for two Runs on the same offer", () => {
    const { confirm, controls } = controlsOf(READY, { preview: READY_STATE });
    controls.confirm();
    controls.confirm();
    expect(confirm.runs).toHaveLength(1);
  });

  it("drops a command that reads once the person cancelled its preview", () => {
    const { confirm, controls, preview } = controlsOf(IDLE);
    controls.start(ASKED);
    controls.cancel();
    preview.runs[0]?.answer(offer("read-only"));
    expect(confirm.runs).toHaveLength(0);
  });

  it("confirms a command that reads at once, with no Run", () => {
    const { confirm, controls, preview } = controlsOf(IDLE);
    controls.start(ASKED);
    preview.runs[0]?.answer(offer("read-only"));
    expect(confirm.runs).toHaveLength(1);
  });

  it("starts nothing between a Run and the next render, so the sent confirmation keeps its answer", () => {
    const { asks, confirm, controls, preview } = controlsOf(READY, {
      preview: READY_STATE,
    });
    controls.confirm();
    controls.start({ ...ASKED, name: "review" });
    expect(preview.runs).toHaveLength(0);
    expect(confirm.resets()).toBe(0);
    expect(asks).toEqual([]);
  });

  it("sends no Run between a start and the next render, so the new ask keeps its preview", () => {
    const { confirm, controls, preview } = controlsOf(READY, {
      preview: READY_STATE,
    });
    controls.start({ ...ASKED, name: "review" });
    controls.confirm();
    expect(preview.runs).toHaveLength(1);
    expect(confirm.runs).toHaveLength(0);
  });

  it("asks again once a conflict shows the offer expired", () => {
    const expired = runOf(ASKED, READY_STATE, {
      status: "done",
      value: "expired",
    });
    expect(expired.status).toBe("expired");
    const { controls, preview } = controlsOf(expired, {
      confirm: { status: "done", value: "expired" },
      preview: READY_STATE,
    });
    controls.askAgain();
    expect(preview.runs).toHaveLength(1);
  });

  it("confirms the same offer once more after no answer, for one Try again", () => {
    const unanswered = runOf(ASKED, READY_STATE, {
      status: "done",
      value: "unanswered",
    });
    const { confirm, controls, preview } = controlsOf(unanswered, {
      confirm: { status: "done", value: "unanswered" },
      preview: READY_STATE,
    });
    controls.retry();
    controls.retry();
    expect(confirm.runs).toHaveLength(1);
    expect(preview.runs).toHaveLength(0);
  });

  it("keeps a confirmation on its way: Cancel waits for its answer", () => {
    const { confirm, controls, preview } = controlsOf(
      { ...AT, status: "confirming" },
      { confirm: RUNNING, preview: READY_STATE },
    );
    controls.cancel();
    expect(confirm.resets()).toBe(0);
    expect(preview.resets()).toBe(0);
  });
});
