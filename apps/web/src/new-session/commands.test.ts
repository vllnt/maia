import type { SessionCreationOutcome } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  failedWith,
  fakePage,
  listed,
  type Sent,
  sessionRecord,
  succeeded,
} from "../testing/fake-page";

import { type RunEnd, startSession } from "./commands";
import {
  FAILED_STEP,
  type NewSessionInput,
  type NextRun,
  nextRun,
  runningStep,
  sessionMayExist,
  type Step,
} from "./form";

const AT = "2026-11-23T08:00:00.000Z";

const workspace = (
  id: string,
  kind: "git-worktree" | "local-main",
  state = "ready",
) => ({
  createdAt: AT,
  id,
  kind,
  name: id,
  projectId: "project_one",
  revision: "1",
  schemaVersion: 1,
  state,
  updatedAt: AT,
});

const receipt = (commandId: unknown, method: string, target: string) => ({
  actorId: "actor_panel",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "1",
  method,
  receiptId: `receipt_${String(commandId)}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: method.startsWith("turn") ? "turn" : "session" },
  updatedAt: AT,
});

const payloadOf = (sent: Sent): object =>
  Reflect.get(JSON.parse(sent.body), "payload") as object;
const methodOf = (sent: Sent): string =>
  String(Reflect.get(payloadOf(sent), "method"));
const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(payloadOf(sent), "parameters") as Record<string, unknown>;

type Refusal = {
  readonly code: string;
  readonly message: string;
  readonly status: number;
};

const NOT_REGISTERED: Refusal = {
  code: "command_not_implemented",
  message: "The harness-a executor is not registered on this node.",
  status: 404,
};

/** A Session of the fake Node in a state, with the failure a failed one records. */
const session = (id: string, revision: string, state: string) =>
  sessionRecord(id, {
    ...(state === "failed"
      ? {
          failure: {
            code: "worker_start_failed",
            message: "The executor would not start.",
          },
        }
      : {}),
    revision,
    state,
    workspaceId: "workspace_main",
  });

/**
 * A Node in memory behind the page's fetch. It keeps the idempotency of the
 * real one: a `session.create` command it already answered returns the same
 * Session, and `receipt.get` finds the receipt of each turn it took. A started
 * Session runs at its first `session.show`, or fails under `failing`. Each
 * method refuses once per entry queued in `refusals`.
 */
const makeNode = (
  workspaces: readonly object[] = [
    workspace("workspace_tree", "git-worktree"),
    workspace("workspace_gone", "local-main", "removing"),
    workspace("workspace_main", "local-main"),
  ],
) => {
  const sessions = new Map<string, string>();
  const turns = new Map<string, object>();
  const refusals = new Map<string, Refusal[]>();
  const settings = { failing: false };
  const answers: Record<string, (sent: Sent) => Response> = {
    ["receipt.get"]: (sent) => {
      const { commandId } = parametersOf(sent);
      const turn = turns.get(String(commandId));
      return turn === undefined
        ? failedWith(
            sent,
            { code: "resource_not_found", message: "No receipt." },
            404,
          )
        : succeeded(sent, {
            method: "receipt.get",
            receipt: receipt(commandId, "turn.send", "turn_one"),
            result: turn,
          });
    },
    ["session.create"]: (sent) => {
      const { commandId } = parametersOf(sent);
      const known = sessions.get(String(commandId));
      const id = known ?? `session_${String(sessions.size + 1)}`;
      sessions.set(String(commandId), id);
      return succeeded(sent, {
        delivery: known === undefined ? "new" : "duplicate",
        method: "session.create",
        receipt: receipt(commandId, "session.create", id),
        session: session(id, "1", "idle"),
      });
    },
    ["session.show"]: (sent) =>
      succeeded(sent, {
        method: "session.show",
        session: session(
          String(parametersOf(sent).sessionId),
          "3",
          settings.failing ? "failed" : "running",
        ),
      }),
    ["session.start"]: (sent) => {
      const { commandId, sessionId } = parametersOf(sent);
      return succeeded(sent, {
        delivery: "new",
        method: "session.start",
        receipt: receipt(commandId, "session.start", String(sessionId)),
        session: session(String(sessionId), "2", "starting"),
      });
    },
    ["turn.send"]: (sent) => {
      const { commandId, input, sessionId } = parametersOf(sent);
      const turn = {
        createdAt: AT,
        id: "turn_one",
        input,
        revision: "1",
        schemaVersion: 1,
        sessionId,
        sessionRevision: "4",
        state: "queued",
        updatedAt: AT,
      };
      turns.set(String(commandId), turn);
      return succeeded(sent, {
        delivery: "new",
        method: "turn.send",
        receipt: receipt(commandId, "turn.send", "turn_one"),
        turn,
      });
    },
    ["workspace.list"]: (sent) => listed(sent, "workspace.list", workspaces),
  };
  const page = fakePage((sent) => {
    const method = methodOf(sent);
    const refusal = refusals.get(method)?.shift();
    if (refusal !== undefined) {
      const { status, ...error } = refusal;
      return failedWith(sent, error, status);
    }
    const answer = answers[method];
    return answer === undefined
      ? failedWith(sent, { code: "unknown", message: `No ${method}.` }, 404)
      : answer(sent);
  });
  return {
    methods: () => page.sent.map(methodOf),
    page,
    refuse: (method: string, refusal: Refusal) => {
      refusals.set(method, [...(refusals.get(method) ?? []), refusal]);
    },
    sent: (method: string) =>
      page.sent.filter((sent) => methodOf(sent) === method).map(parametersOf),
    sessions,
    settings,
    turns,
  };
};

const INPUT: NewSessionInput = {
  projectId: "project_one",
  session: { executor: "harness-a", title: "Fix" },
  split: "whole",
  text: "Fix the build",
};

const run = async (
  node: ReturnType<typeof makeNode>,
  next?: NextRun,
): Promise<{ readonly end: RunEnd; readonly steps: readonly Step[] }> => {
  const outcomes: SessionCreationOutcome[] = [];
  const end = await Effect.runPromise(
    startSession(next ?? { input: INPUT }, (outcome) => {
      outcomes.push(outcome);
    }).pipe(
      Effect.provide(
        Layer.succeed(Connection, makeConnection(node.page.platform)),
      ),
    ),
  );
  const steps = outcomes.map((outcome) => runningStep(outcome));
  return {
    end,
    steps: steps.filter((step, index) => step !== steps[index - 1]),
  };
};

/** The attempt a failed run keeps, as the next press picks it up. */
const retryOf = (end: RunEnd, input: NewSessionInput = INPUT): NextRun => {
  if (end.status !== "failed") throw new Error("The run did not fail.");
  const next = nextRun(end.attempt, input);
  if (next === undefined) throw new Error("Nothing to run.");
  return next;
};

const failureOf = (end: RunEnd) => {
  if (end.status !== "failed") throw new Error("The run did not fail.");
  return end.failure;
};

describe("starting a Session with its first message", () => {
  it("reads the Workspace, creates, starts, waits and sends the message, in that order", async () => {
    const node = makeNode();
    const { end, steps } = await run(node);
    expect(node.methods()).toStrictEqual([
      "workspace.list",
      "session.create",
      "session.start",
      "session.show",
      "turn.send",
    ]);
    expect(node.sent("workspace.list")[0]).toMatchObject({
      projectId: "project_one",
    });
    const [create] = node.sent("session.create");
    expect(create).toStrictEqual({
      commandId: create?.commandId,
      executor: "harness-a",
      expectedRevision: "0",
      title: "Fix",
      workspaceId: "workspace_main",
    });
    expect(create?.commandId).toMatch(/^command_[0-9a-f]{32}$/u);
    expect(node.sent("session.start")[0]).toMatchObject({
      expectedRevision: "1",
      sessionId: "session_1",
    });
    expect(node.sent("turn.send")[0]).toMatchObject({
      expectedRevision: "3",
      input: { text: "Fix the build", type: "text" },
      sessionId: "session_1",
    });
    expect(end).toStrictEqual({
      session: { projectId: "project_one", sessionId: "session_1" },
      status: "started",
    });
    expect(steps).toStrictEqual(["creating", "starting", "waiting", "sending"]);
  });

  it("keeps the Node's words and names the step when the create is refused, with no Session", async () => {
    const node = makeNode();
    node.refuse("session.create", NOT_REGISTERED);
    const { end } = await run(node);
    expect(failureOf(end)).toStrictEqual({
      step: FAILED_STEP["session.create"],
      text: "The harness-a executor is not registered on this node.",
    });
    expect(node.methods()).toStrictEqual(["workspace.list", "session.create"]);
    expect(node.sessions.size).toBe(0);
    expect(end.status === "failed" && sessionMayExist(end.attempt)).toBe(false);
  });

  it("retries a refused create under the same command ID, without reading the Workspace again", async () => {
    const node = makeNode();
    node.refuse("session.create", NOT_REGISTERED);
    const first = await run(node);
    const second = await run(node, retryOf(first.end));
    expect(second.end.status).toBe("started");
    expect(node.sent("workspace.list")).toHaveLength(1);
    const [refused, accepted] = node.sent("session.create");
    expect(accepted).toStrictEqual(refused);
    expect(second.steps[0]).toBe("resuming");
    expect(node.sessions.size).toBe(1);
  });

  it("says the Session exists when the start is refused, and a retry makes no second one", async () => {
    const node = makeNode();
    node.refuse("session.start", {
      code: "configuration_invalid",
      message: "Exactly one default Maia provider pool is required.",
      status: 409,
    });
    const first = await run(node);
    expect(failureOf(first.end)).toStrictEqual({
      session: { projectId: "project_one", sessionId: "session_1" },
      step: FAILED_STEP["session.start"],
      text: "Exactly one default Maia provider pool is required.",
    });
    expect(
      first.end.status === "failed" && sessionMayExist(first.end.attempt),
    ).toBe(true);
    // The form changed since: the run that may have made a Session runs again unchanged.
    const second = await run(
      node,
      retryOf(first.end, { ...INPUT, text: "Another task" }),
    );
    expect(second.end).toStrictEqual({
      session: { projectId: "project_one", sessionId: "session_1" },
      status: "started",
    });
    expect(node.sessions.size).toBe(1);
    const creates = node.sent("session.create");
    expect(creates).toHaveLength(2);
    expect(creates[1]).toStrictEqual(creates[0]);
    const starts = node.sent("session.start");
    expect(starts[1]).toStrictEqual(starts[0]);
    expect(node.sent("turn.send")[0]).toMatchObject({
      input: { text: "Fix the build", type: "text" },
    });
  });

  it("shows why a Session that never ran failed", async () => {
    const node = makeNode();
    node.settings.failing = true;
    const { end } = await run(node);
    expect(failureOf(end)).toStrictEqual({
      session: { projectId: "project_one", sessionId: "session_1" },
      step: FAILED_STEP["session.show"],
      text: "The executor would not start.",
    });
    expect(node.sent("turn.send")).toHaveLength(0);
  });

  it("keeps the Node's words when the first message is refused, and sends the same turn once on retry", async () => {
    const node = makeNode();
    node.refuse("turn.send", {
      code: "role_denied",
      message: "The panel role may not send turns.",
      status: 403,
    });
    const first = await run(node);
    expect(failureOf(first.end)).toStrictEqual({
      session: { projectId: "project_one", sessionId: "session_1" },
      step: FAILED_STEP["turn.send"],
      text: "The panel role may not send turns.",
    });
    const second = await run(node, retryOf(first.end));
    expect(second.end.status).toBe("started");
    const sends = node.sent("turn.send");
    expect(sends).toHaveLength(2);
    expect(sends[1]).toStrictEqual(sends[0]);
    expect(node.turns.size).toBe(1);
    expect(node.sessions.size).toBe(1);
    // The Node saw the turn once already, so the retry does not wait again.
    expect(node.sent("session.show")).toHaveLength(1);
    expect(second.steps).not.toContain("waiting");
  });

  it("says so and creates nothing when the Project has no ready Workspace", async () => {
    const node = makeNode([
      workspace("workspace_gone", "local-main", "failed"),
    ]);
    const { end } = await run(node);
    expect(end).toStrictEqual({
      failure: {
        step: FAILED_STEP["workspace.list"],
        text: "The Project has no ready execution Workspace.",
      },
      status: "failed",
    });
    expect(node.methods()).toStrictEqual(["workspace.list"]);
  });

  it("shows the Node's words when it refuses the Workspace list", async () => {
    const node = makeNode();
    node.refuse("workspace.list", {
      code: "role_denied",
      message: "The reader role may not do this.",
      status: 403,
    });
    const { end } = await run(node);
    expect(failureOf(end)).toStrictEqual({
      step: FAILED_STEP["workspace.list"],
      text: "The reader role may not do this.",
    });
  });
});
