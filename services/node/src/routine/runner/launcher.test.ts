import { it } from "@effect/vitest";
import {
  HOLD_ADMISSION_ERROR_CODE,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect, Fiber, Logger } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ClaimedFire, FinishedFireSession, Judgement } from "../index.js";

import {
  makeRoutineLauncher,
  makeRoutineStopper,
  type RoutineExecute,
  type RoutinePrincipal,
} from "./launcher.js";

const fire: ClaimedFire = {
  fireId: `fire_${"a".repeat(32)}`,
  routineId: `routine_${"b".repeat(32)}`,
  scheduledAt: "2026-10-03T10:15:00.000Z",
  template: {
    executor: "claude-code",
    projectId: "project_01",
    prompt: "Triage the queue.",
  },
};

const homeSessionId = "session_home";

/** A fire of a routine that continues its Agent's home Session, as the claim hands it over. */
const standingFire: ClaimedFire = {
  fireId: fire.fireId,
  homeSessionId,
  routineId: fire.routineId,
  scheduledAt: fire.scheduledAt,
  template: {
    agentId: `agent_${"c".repeat(32)}`,
    mode: "continue",
    projectId: fire.template.projectId,
    prompt: "Check the queue.",
  },
};

const finished: FinishedFireSession = {
  fireId: fire.fireId,
  projectId: fire.template.projectId,
  revision: "7",
  routineId: fire.routineId,
  sessionId: "session_1",
};

const workspace = (value: {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly state?: string;
}) => ({ state: "ready", ...value });

const reply = (value: object): LocalNodeSuccessResult =>
  value as LocalNodeSuccessResult;

type NodeScript = {
  readonly failAt?: { readonly error: Error; readonly method: string };
  /** What each re-judgement of the fire finds, in order; the home Session stays open once they run out. */
  readonly judgements?: readonly Judgement[];
  /** The revision each `session.show` reports, in order; `"1"` once they run out. */
  readonly revisions?: readonly string[];
  readonly states?: readonly string[];
  readonly workspaces?: readonly ReturnType<typeof workspace>[];
};

/** A Node that answers each launch request with the smallest result the launcher reads. */
const fakeNode = (script: NodeScript = {}) => {
  const requests: LocalNodeRequestPayload[] = [];
  const principals: { method: string; principal: RoutinePrincipal }[] = [];
  const attached: { fireId: string; sessionId: string }[] = [];
  const states = script.states ?? ["running"];
  let shown = 0;
  const execute: RoutineExecute = (principal, request) => {
    requests.push(request);
    principals.push({ method: request.method, principal });
    if (script.failAt?.method === request.method)
      return Effect.fail(script.failAt.error as never);
    const session = { id: "session_1", revision: "1" };
    switch (request.method) {
      case "session.create":
      case "session.resume":
      case "session.start":
      case "session.stop":
        return Effect.succeed(reply({ method: request.method, session }));
      case "session.show": {
        const nth = shown++;
        return Effect.succeed(
          reply({
            method: request.method,
            session: {
              ...session,
              revision: script.revisions?.[nth] ?? session.revision,
              state: states[Math.min(nth, states.length - 1)],
            },
          }),
        );
      }
      case "turn.send":
        return Effect.succeed(
          reply({ method: request.method, turn: { id: "turn_1" } }),
        );
      case "workspace.list":
        return Effect.succeed(
          reply({
            items: script.workspaces ?? [
              workspace({
                id: "workspace_a",
                kind: "local-main",
                name: "main",
              }),
            ],
            method: request.method,
          }),
        );
    }
  };
  let judged = 0;
  const launch = makeRoutineLauncher({
    attachSession: (input) => Effect.sync(() => void attached.push(input)),
    execute,
    judgeFire: () =>
      Effect.sync(() => script.judgements?.[judged++] ?? { homeSessionId }),
    pollMilliseconds: 1000,
    runningDeadlineMilliseconds: 10_000,
  });
  return {
    attached,
    launch,
    principals,
    requests,
    stop: makeRoutineStopper({ execute }),
  };
};

const methodsOf = (node: ReturnType<typeof fakeNode>) =>
  node.requests.map(({ method }) => method);

const sendIdsOf = (node: ReturnType<typeof fakeNode>) =>
  node.requests.flatMap((request) =>
    request.method === "turn.send" ? [request.parameters.commandId] : [],
  );

/** Steps the test clock one second at a time so each poll registers its next sleep. */
const advanceSeconds = (seconds: number) =>
  Effect.forEach(
    Array.from({ length: seconds }),
    () => TestClock.adjust("1 second"),
    { discard: true },
  );

describe("routine launcher", () => {
  it.effect(
    "creates, attaches, starts, waits for running and sends the prompt",
    () =>
      Effect.gen(function* () {
        const node = fakeNode({
          states: ["starting", "starting", "running"],
          workspaces: [
            workspace({ id: "workspace_z", kind: "worktree", name: "zeta" }),
            workspace({ id: "workspace_m", kind: "local-main", name: "main" }),
            workspace({
              id: "workspace_s",
              kind: "local-main",
              name: "stopped",
              state: "archived",
            }),
          ],
        });
        const fiber = yield* Effect.forkChild(node.launch(fire));
        yield* advanceSeconds(5);
        expect(yield* Fiber.join(fiber)).toEqual({
          sessionId: "session_1",
          turnId: "turn_1",
        });
        expect(node.requests.map(({ method }) => method)).toEqual([
          "workspace.list",
          "session.create",
          "session.start",
          "session.show",
          "session.show",
          "session.show",
          "turn.send",
        ]);
        expect(node.requests[1]?.parameters).toMatchObject({
          commandId: `${fire.fireId}.create`,
          executor: "claude-code",
          workspaceId: "workspace_m",
        });
        expect(node.requests.at(-1)?.parameters).toMatchObject({
          commandId: `${fire.fireId}.send`,
          input: { text: "Triage the queue.", type: "text" },
        });
        expect(node.attached).toEqual([
          { fireId: fire.fireId, sessionId: "session_1" },
        ]);
      }),
  );

  it.effect("creates the Session of an Agent from the Agent alone", () =>
    Effect.gen(function* () {
      const agentId = `agent_${"c".repeat(32)}`;
      const node = fakeNode();
      const fiber = yield* Effect.forkChild(
        node.launch({
          ...fire,
          template: {
            agentId,
            projectId: fire.template.projectId,
            prompt: fire.template.prompt,
          },
        }),
      );
      yield* advanceSeconds(2);
      yield* Fiber.join(fiber);
      expect(node.requests[1]).toStrictEqual({
        method: "session.create",
        parameters: {
          agentId,
          commandId: `${fire.fireId}.create`,
          expectedRevision: "0",
          workspaceId: "workspace_a",
        },
      });
    }),
  );

  it.effect(
    "acts as the routine: its Project first, then its own Session only",
    () =>
      Effect.gen(function* () {
        const node = fakeNode();
        const fiber = yield* Effect.forkChild(node.launch(fire));
        yield* advanceSeconds(2);
        yield* Fiber.join(fiber);
        const scope = {
          projectId: fire.template.projectId,
          routineId: fire.routineId,
        };
        expect(node.principals).toEqual([
          { method: "workspace.list", principal: scope },
          { method: "session.create", principal: scope },
          ...["session.start", "session.show", "turn.send"].map((method) => ({
            method,
            principal: { ...scope, sessionId: "session_1" },
          })),
        ]);
      }),
  );

  it.effect("fails typed when the Project has no ready Workspace", () =>
    Effect.gen(function* () {
      const node = fakeNode({
        workspaces: [
          workspace({
            id: "w",
            kind: "local-main",
            name: "m",
            state: "archived",
          }),
        ],
      });
      const failure = yield* Effect.flip(node.launch(fire));
      expect(failure.reason).toBe("workspace_unavailable");
      expect(node.requests).toHaveLength(1);
    }),
  );

  it.effect.each([
    [HOLD_ADMISSION_ERROR_CODE, "held"],
    ["saturated", "saturated"],
    ["storage_failed", "launch_failed"],
  ] as const)(
    "maps the Node error %s to the fire reason %s",
    ([code, reason]) =>
      Effect.gen(function* () {
        const node = fakeNode({
          failAt: {
            error: makeNodeRuntimeError(code, "Refused."),
            method: "session.create",
          },
        });
        const failure = yield* Effect.flip(node.launch(fire));
        expect(failure.reason).toBe(reason);
        expect(node.attached).toEqual([]);
      }),
  );

  it.effect(
    "logs the code and the Node's own message of a refused launch",
    () =>
      Effect.gen(function* () {
        const logged: unknown[] = [];
        const node = fakeNode({
          failAt: {
            error: makeNodeRuntimeError(
              "configuration_invalid",
              "Codex needs bubblewrap (bwrap) on this host.",
            ),
            method: "session.create",
          },
        });
        yield* Effect.flip(node.launch(fire)).pipe(
          Effect.provide(
            Logger.layer([
              Logger.make(({ message }) => {
                logged.push(message);
              }),
            ]),
          ),
        );
        expect(logged).toEqual([
          [
            "maia.node.routine_launch_failed",
            new Map([
              ["code", "configuration_invalid"],
              ["message", "Codex needs bubblewrap (bwrap) on this host."],
            ]),
          ],
        ]);
      }),
  );

  it.effect(
    "fails a full Node's start as saturated and keeps the Session on the fire",
    () =>
      Effect.gen(function* () {
        const node = fakeNode({
          failAt: {
            error: makeNodeRuntimeError(
              "saturated",
              "The active session capacity is exhausted.",
              true,
            ),
            method: "session.start",
          },
        });
        const failure = yield* Effect.flip(node.launch(fire));
        expect(failure.reason).toBe("saturated");
        expect(node.attached).toEqual([
          { fireId: fire.fireId, sessionId: "session_1" },
        ]);
        expect(node.requests.map(({ method }) => method)).not.toContain(
          "turn.send",
        );
      }),
  );

  it.effect(
    "stops a finished Session at the revision the eligibility query read",
    () =>
      Effect.gen(function* () {
        const node = fakeNode();
        yield* node.stop(finished);
        expect(node.principals).toEqual([
          {
            method: "session.stop",
            principal: {
              projectId: fire.template.projectId,
              routineId: fire.routineId,
              sessionId: "session_1",
            },
          },
        ]);
        expect(node.requests).toEqual([
          {
            method: "session.stop",
            parameters: {
              commandId: `${fire.fireId}.stop.7`,
              expectedRevision: "7",
              sessionId: "session_1",
            },
          },
        ]);
      }),
  );

  it.effect("reports no failure when the Node refuses the stop", () =>
    Effect.gen(function* () {
      const node = fakeNode({
        failAt: {
          error: makeNodeRuntimeError("storage_conflict", "Changed.", true),
          method: "session.stop",
        },
      });
      yield* node.stop({ ...finished, revision: "1" });
      expect(node.requests).toHaveLength(1);
    }),
  );

  it.effect("fails typed and sends no turn when the Session stops", () =>
    Effect.gen(function* () {
      const node = fakeNode({ states: ["starting", "failed"] });
      const fiber = yield* Effect.forkChild(Effect.flip(node.launch(fire)));
      yield* advanceSeconds(5);
      expect((yield* Fiber.join(fiber)).reason).toBe("launch_failed");
      expect(node.requests.map(({ method }) => method)).not.toContain(
        "turn.send",
      );
    }),
  );

  it.effect("fails typed when the Session never runs before the deadline", () =>
    Effect.gen(function* () {
      const node = fakeNode({ states: ["starting"] });
      const fiber = yield* Effect.forkChild(Effect.flip(node.launch(fire)));
      yield* advanceSeconds(11);
      expect((yield* Fiber.join(fiber)).reason).toBe("launch_failed");
      expect(node.requests.map(({ method }) => method)).not.toContain(
        "turn.send",
      );
    }),
  );

  describe("continue", () => {
    it.effect("sends the prompt to a running home Session as the routine", () =>
      Effect.gen(function* () {
        const node = fakeNode();
        expect(yield* node.launch(standingFire)).toEqual({
          sessionId: homeSessionId,
          turnId: "turn_1",
        });
        expect(node.requests).toEqual([
          { method: "session.show", parameters: { sessionId: homeSessionId } },
          {
            method: "turn.send",
            parameters: {
              commandId: `${fire.fireId}.send`,
              expectedRevision: "1",
              input: { text: "Check the queue.", type: "text" },
              sessionId: homeSessionId,
            },
          },
        ]);
        expect(node.attached).toEqual([
          { fireId: fire.fireId, sessionId: homeSessionId },
        ]);
        expect(node.principals.map(({ principal }) => principal)).toEqual([
          {
            projectId: fire.template.projectId,
            routineId: fire.routineId,
            sessionId: homeSessionId,
          },
          {
            projectId: fire.template.projectId,
            routineId: fire.routineId,
            sessionId: homeSessionId,
          },
        ]);
      }),
    );

    it.effect("lands two fires in the same Session and creates none", () =>
      Effect.gen(function* () {
        const node = fakeNode();
        const first = yield* node.launch(standingFire);
        const second = yield* node.launch({
          ...standingFire,
          fireId: `fire_${"d".repeat(32)}`,
        });
        expect([first.sessionId, second.sessionId]).toEqual([
          homeSessionId,
          homeSessionId,
        ]);
        expect(methodsOf(node)).toEqual([
          "session.show",
          "turn.send",
          "session.show",
          "turn.send",
        ]);
        expect(sendIdsOf(node)).toEqual([
          `${fire.fireId}.send`,
          `fire_${"d".repeat(32)}.send`,
        ]);
      }),
    );

    it.effect(
      "resumes a stopped home Session, waits for it to run and sends at its new revision",
      () =>
        Effect.gen(function* () {
          const node = fakeNode({
            revisions: ["3", "4", "5"],
            states: ["stopped", "starting", "running"],
          });
          const fiber = yield* Effect.forkChild(node.launch(standingFire));
          yield* advanceSeconds(3);
          expect(yield* Fiber.join(fiber)).toEqual({
            sessionId: homeSessionId,
            turnId: "turn_1",
          });
          expect(methodsOf(node)).toEqual([
            "session.show",
            "session.resume",
            "session.show",
            "session.show",
            "turn.send",
          ]);
          expect(node.requests[1]).toEqual({
            method: "session.resume",
            parameters: {
              commandId: `${fire.fireId}.resume`,
              expectedRevision: "3",
              sessionId: homeSessionId,
            },
          });
          expect(node.requests.at(-1)?.parameters).toMatchObject({
            commandId: `${fire.fireId}.send`,
            expectedRevision: "5",
          });
        }),
    );

    it.effect.each([
      [{ blocker: "agent_disabled" }, "agent_disabled"],
      [{ blocker: "held" }, "held"],
      [{ blocker: "home_session_unavailable" }, "home_session_unavailable"],
      [{}, "home_session_unavailable"],
    ] as const)(
      "fails typed and touches nothing when an attempt judges the fire %j",
      ([judgement, reason]) =>
        Effect.gen(function* () {
          const node = fakeNode({ judgements: [judgement] });
          const failure = yield* Effect.flip(node.launch(standingFire));
          expect(failure.reason).toBe(reason);
          expect(node.requests).toEqual([]);
          expect(node.attached).toEqual([]);
        }),
    );

    it.effect(
      "fails typed and sends no turn when the Agent is disabled while a resume waits",
      () =>
        Effect.gen(function* () {
          const node = fakeNode({
            judgements: [{ homeSessionId }, { blocker: "agent_disabled" }],
            states: ["stopped", "starting", "running"],
          });
          const fiber = yield* Effect.forkChild(
            Effect.flip(node.launch(standingFire)),
          );
          yield* advanceSeconds(3);
          expect((yield* Fiber.join(fiber)).reason).toBe("agent_disabled");
          expect(methodsOf(node)).toEqual([
            "session.show",
            "session.resume",
            "session.show",
            "session.show",
          ]);
        }),
    );

    it.effect.each([
      "failed",
      "idle",
      "interrupted",
      "stopping",
      "waiting-approval",
    ] as const)(
      "fails typed and sends nothing when the home Session is %s",
      (state) =>
        Effect.gen(function* () {
          const node = fakeNode({ states: [state] });
          const failure = yield* Effect.flip(node.launch(standingFire));
          expect(failure.reason).toBe("home_session_unavailable");
          expect(methodsOf(node)).toEqual(["session.show"]);
        }),
    );

    it.effect("fails a full Node's resume as saturated and sends no turn", () =>
      Effect.gen(function* () {
        const node = fakeNode({
          failAt: {
            error: makeNodeRuntimeError(
              "saturated",
              "The active session capacity is exhausted.",
              true,
            ),
            method: "session.resume",
          },
          states: ["stopped"],
        });
        const failure = yield* Effect.flip(node.launch(standingFire));
        expect(failure.reason).toBe("saturated");
        expect(methodsOf(node)).toEqual(["session.show", "session.resume"]);
      }),
    );
  });
});
