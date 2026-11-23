import { useState } from "react";

import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CommandState } from "../../../command/index.js";
import { HostProvider } from "../../../host/index.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Reply,
  type Script,
} from "../../../testing/scripted-transport.js";

import { type GoalChanged, MAX_GOAL_TEXT_BYTES } from "./operations.js";
import {
  answerChange,
  changed,
  GOAL,
  NEXT_TEXT,
  nil,
  SESSION,
  shown,
} from "./testing/goal-fixtures.js";
import {
  goalChange,
  type GoalHandle,
  goalProblem,
  readGoal,
  useCompletions,
  useGoal,
} from "./use-goal.js";

const node = (script: Script) => scriptedReads(answerWith(script));

/** What one read of the goal gives when the Node answers `reply`: the goal, or the fault the screen words. */
const read = (reply: Reply) =>
  Effect.runPromise(
    readGoal(node({ "goal.show": reply }).client, SESSION).pipe(
      Effect.match({
        onFailure: (fault) => ({ fault }),
        onSuccess: (goal) => ({ goal }),
      }),
    ),
  );

describe("the goal read", () => {
  it.each([GOAL, nil])("gives the goal %j", async (goal) => {
    expect(await read({ result: shown(goal) })).toEqual({ goal: shown(goal) });
  });

  it.each([
    [{ refusal: "unsupported_method" }, "unavailable"],
    [{ refusal: "role_denied" }, "denied"],
    [{ silence: true }, "offline"],
    [{ refusal: "resource_not_found" }, "not_found"],
    [{ result: { ...shown(GOAL), revision: "0" } }, "offline"],
  ] as const)("faults, never shows a goal, on %j", async (reply, fault) => {
    expect(await read(reply)).toEqual({ fault });
  });
});

describe("the change a person's text means", () => {
  it("is a set when the Session has no goal, else an update of the revision shown", () => {
    expect(goalChange(nil, "Ship it.")).toEqual({
      kind: "set",
      text: "Ship it.",
    });
    expect(goalChange(GOAL, "Ship it.")).toEqual({
      expectedRevision: "3",
      kind: "update",
      text: "Ship it.",
    });
  });
});

describe("the goal text check", () => {
  it("refuses blank text and says why", () => {
    expect(goalProblem(" \n\t ")).toBe("Enter the goal text.");
  });

  it("takes text up to the limit", () => {
    expect(goalProblem("a".repeat(MAX_GOAL_TEXT_BYTES))).toBeUndefined();
  });

  it("refuses text over the limit, counted in bytes, and names the size and the limit", () => {
    expect(goalProblem("a".repeat(MAX_GOAL_TEXT_BYTES + 1))).toBe(
      "The goal is 131073 bytes. The limit is 131072.",
    );
    expect(goalProblem("é".repeat(MAX_GOAL_TEXT_BYTES / 2 + 1))).toBe(
      "The goal is 131074 bytes. The limit is 131072.",
    );
  });
});

const RUNNING: CommandState<GoalChanged> = { status: "running" };

const done = (method: GoalChanged["method"]): CommandState<GoalChanged> => ({
  receipt: changed(method, "command_test"),
  status: "done",
});

/**
 * The count after the command passes through `states`, one per render pass: a
 * render-phase update walks the probe along them, as the command's own
 * updates walk a screen.
 */
const completionsAfter = (states: readonly CommandState<GoalChanged>[]) => {
  const Probe = () => {
    const [step, setStep] = useState(0);
    const completed = useCompletions(states[step] ?? RUNNING);
    if (step < states.length - 1) setStep(step + 1);
    return <p>{completed}</p>;
  };
  return renderToStaticMarkup(<Probe />);
};

describe("the completions of the change command", () => {
  it.each([
    ["a change that completes", [RUNNING, done("goal.set")], "1"],
    [
      "each change that completes",
      [RUNNING, done("goal.set"), RUNNING, done("goal.update")],
      "2",
    ],
    [
      "not the reset of a completed change",
      [RUNNING, done("goal.set"), { status: "idle" }],
      "1",
    ],
    [
      "not a change that failed",
      [RUNNING, { reason: "conflict", status: "failed" }],
      "0",
    ],
    [
      "not a change done before the first render",
      [done("goal.set"), { status: "idle" }],
      "0",
    ],
  ] as const)("counts %s", (_name, states, count) => {
    expect(completionsAfter(states)).toBe(`<p>${count}</p>`);
  });
});

/** Renders the hook once under a scripted host and returns the handle it gave that render. */
const mounted = (script: Script) => {
  const scripted = node(script);
  const held: { handle?: GoalHandle } = {};
  const Probe = () => {
    held.handle = useGoal(SESSION);
    return <p>{held.handle.goal.status}</p>;
  };
  const html = renderToStaticMarkup(
    <HostProvider value={scripted.host}>
      <Probe />
    </HostProvider>,
  );
  return { ...scripted, handle: held.handle, html };
};

const CHANGED = { "goal.update": answerChange("goal.update") };

describe("the goal hook", () => {
  it("starts loading and idle, and asks for nothing before the screen mounts", () => {
    const { handle, html, requests } = mounted({});
    expect(html).toBe("<p>loading</p>");
    expect(handle?.change.state).toEqual({ status: "idle" });
    expect(requests).toEqual([]);
  });

  it("sends an update with the revision the person saw, under one command ID", async () => {
    const { handle, requests } = mounted(CHANGED);
    handle?.change.start({
      expectedRevision: GOAL.revision,
      kind: "update",
      text: NEXT_TEXT,
    });
    await expect
      .poll(() => requests.map(({ method }) => method))
      .toEqual(["goal.update"]);
    expect(requests[0]?.parameters).toMatchObject({
      expectedRevision: GOAL.revision,
      sessionId: SESSION,
      text: NEXT_TEXT,
    });
    expect(requests[0]?.parameters).toHaveProperty(
      "commandId",
      expect.stringMatching(/^command_[0-9a-f]{32}$/u),
    );
  });
});
