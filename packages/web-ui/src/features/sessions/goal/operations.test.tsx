import { classifyClientError } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import type { CommandCall } from "../../../command/index.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import {
  answerWith,
  type Reply,
  type Script,
} from "../../../testing/scripted-transport.js";

import { changeGoal, type GoalChange, showGoal } from "./operations.js";
import {
  answerChange,
  changed,
  GOAL,
  NEXT_TEXT,
  nil,
  SESSION,
  shown,
} from "./testing/goal-fixtures.js";

const OPTIONS = {
  messageId: "panel_test",
  signal: new AbortController().signal,
};

const CALL: CommandCall = { commandId: "command_test", options: OPTIONS };

const node = (script: Script) => scriptedReads(answerWith(script));

describe("goal.show", () => {
  it.each([
    ["a goal", GOAL],
    ["no goal", nil],
  ])("asks for the Session's goal and decodes %s", async (_name, goal) => {
    const { client, requests } = node({ "goal.show": { result: shown(goal) } });
    expect(await showGoal(client, SESSION, OPTIONS)).toEqual(shown(goal));
    expect(requests.map(({ method }) => method)).toEqual(["goal.show"]);
    expect(requests[0]?.parameters).toEqual({ sessionId: SESSION });
  });
});

const UPDATE: GoalChange = {
  expectedRevision: GOAL.revision,
  kind: "update",
  text: NEXT_TEXT,
};

const CHANGES: readonly (readonly [GoalChange, GoalChange["kind"], object])[] =
  [
    [{ kind: "set", text: GOAL.text }, "set", { text: GOAL.text }],
    [UPDATE, "update", { expectedRevision: GOAL.revision, text: NEXT_TEXT }],
    [
      { expectedRevision: GOAL.revision, kind: "clear" },
      "clear",
      { expectedRevision: GOAL.revision },
    ],
  ];

describe("the goal mutations", () => {
  it.each(CHANGES)(
    "send %j as goal.%s and decode its answer",
    async (change, kind, fields) => {
      const method = `goal.${kind}` as const;
      const { client, requests } = node({ [method]: answerChange(method) });
      expect(
        await changeGoal(client, { change, sessionId: SESSION }, CALL),
      ).toEqual(changed(method, CALL.commandId));
      expect(requests.map(({ method: sent }) => sent)).toEqual([method]);
      expect(requests[0]?.parameters).toEqual({
        ...fields,
        commandId: CALL.commandId,
        sessionId: SESSION,
      });
    },
  );

  it.each([
    [{ refusal: "storage_conflict" }, "conflict"],
    [{ refusal: "unsupported_method" }, "unavailable"],
  ] as const satisfies readonly (readonly [Reply, string])[])(
    "classify a Node's %j as %s",
    async (reply, kind) => {
      const { client } = node({ "goal.update": reply });
      const error = await changeGoal(
        client,
        { change: UPDATE, sessionId: SESSION },
        CALL,
      ).then(
        () => new Error("The request resolved."),
        (error_: unknown) => error_,
      );
      expect(classifyClientError(error, { mutation: true }).kind).toBe(kind);
    },
  );
});
