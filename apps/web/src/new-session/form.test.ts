import {
  MAX_TURN_INPUT_BYTES,
  type SessionCreationOutcome,
  type SessionCreationPlan,
} from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import type { HarnessOption } from "../composer";

import {
  type Attempt,
  FAILED_STEP,
  failureOf,
  keptAttempt,
  MESSAGE_REQUIRED,
  MESSAGE_TOO_LONG,
  type NewSessionDraft,
  newSessionForm,
  type NewSessionInput,
  nextRun,
  NO_REASON,
  planFailure,
  PROJECT_REQUIRED,
  runningStep,
  sessionMayExist,
  STEP_TEXT,
  stoppedRun,
} from "./form";

const ONE = { id: "project_one", name: "One" };
const TWO = { id: "project_two", name: "Two" };
const PROJECTS = [ONE, TWO];
const HARNESSES: readonly HarnessOption[] = [
  { id: "harness-a", label: "Harness A" },
  { id: "harness-b", label: "Harness B" },
];

const draft = (fields: Partial<NewSessionDraft> = {}): NewSessionDraft => ({
  harnessId: "",
  message: "Fix the build",
  projectId: ONE.id,
  title: "",
  ...fields,
});

const input = (fields: Partial<NewSessionInput> = {}): NewSessionInput => ({
  projectId: ONE.id,
  session: {},
  split: "whole",
  text: "Fix the build",
  ...fields,
});

describe("the New Session form", () => {
  it("needs a Project the app read, and says so once the person pressed Start Session", () => {
    const none = newSessionForm(draft({ projectId: "" }), {
      projects: PROJECTS,
    });
    expect(none.problems).toStrictEqual({});
    expect(none.input).toBeUndefined();
    const pressed = newSessionForm(
      draft({ projectId: "" }),
      { projects: PROJECTS },
      true,
    );
    expect(pressed.problems).toStrictEqual({ project: PROJECT_REQUIRED });
    const gone = newSessionForm(
      draft({ projectId: "project_gone" }),
      { projects: PROJECTS },
      true,
    );
    expect(gone.problems.project).toBe(PROJECT_REQUIRED);
    expect(gone.input).toBeUndefined();
  });

  it("needs a first message, and says so once the person pressed Start Session", () => {
    const empty = newSessionForm(draft({ message: " \n " }), {
      projects: PROJECTS,
    });
    expect(empty.problems).toStrictEqual({});
    expect(empty.input).toBeUndefined();
    const pressed = newSessionForm(
      draft({ message: " \n " }),
      { projects: PROJECTS },
      true,
    );
    expect(pressed.problems).toStrictEqual({ message: MESSAGE_REQUIRED });
    expect(pressed.input).toBeUndefined();
  });

  it("builds the SDK's input: one whole first turn in the Project, trimmed", () => {
    const form = newSessionForm(
      draft({
        message: "  Fix the build\nthen the tests  ",
        projectId: TWO.id,
      }),
      { projects: PROJECTS },
    );
    expect(form.problems).toStrictEqual({});
    expect(form.input).toStrictEqual({
      projectId: TWO.id,
      session: {},
      split: "whole",
      text: "Fix the build\nthen the tests",
    });
  });

  it("takes a message at the bound of a turn and refuses one past it at once", () => {
    const atLimit = newSessionForm(
      draft({ message: "a".repeat(MAX_TURN_INPUT_BYTES) }),
      { projects: PROJECTS },
    );
    expect(atLimit.problems.message).toBeUndefined();
    expect(atLimit.input?.text).toHaveLength(MAX_TURN_INPUT_BYTES);
    const past = newSessionForm(
      draft({ message: "a".repeat(MAX_TURN_INPUT_BYTES + 1) }),
      { projects: PROJECTS },
    );
    expect(past.problems.message).toBe(MESSAGE_TOO_LONG);
    expect(MESSAGE_TOO_LONG).toContain("16384 bytes");
    expect(past.input).toBeUndefined();
  });

  it("counts the bound in UTF-8 bytes, not characters", () => {
    // "é" is one character and two bytes.
    const half = MAX_TURN_INPUT_BYTES / 2;
    expect(
      newSessionForm(draft({ message: "é".repeat(half) }), {
        projects: PROJECTS,
      }).problems.message,
    ).toBeUndefined();
    expect(
      newSessionForm(draft({ message: "é".repeat(half + 1) }), {
        projects: PROJECTS,
      }).problems.message,
    ).toBe(MESSAGE_TOO_LONG);
  });

  it("trims the title and leaves an empty one out", () => {
    expect(
      newSessionForm(draft({ title: "  Fix the build  " }), {
        projects: PROJECTS,
      }).input?.session,
    ).toStrictEqual({ title: "Fix the build" });
    expect(
      newSessionForm(draft({ title: "   " }), { projects: PROJECTS }).input
        ?.session,
    ).toStrictEqual({});
  });

  it("takes a title at the operation's limit and refuses one past it", () => {
    // The limit is session.create's own: 80 characters.
    const atLimit = newSessionForm(draft({ title: "a".repeat(80) }), {
      projects: PROJECTS,
    });
    expect(atLimit.problems.title).toBeUndefined();
    expect(atLimit.input?.session.title).toHaveLength(80);
    const past = newSessionForm(draft({ title: "a".repeat(81) }), {
      projects: PROJECTS,
    });
    expect(past.problems.title).toMatch(/^The title must be .*80\.$/u);
    expect(past.input).toBeUndefined();
  });

  it("refuses a title of more than one line, in the schema's words", () => {
    const form = newSessionForm(draft({ title: "One\nTwo" }), {
      projects: PROJECTS,
    });
    expect(form.problems.title).toBe(
      "The title must be a one-line title of 1 to 80 characters without surrounding spaces.",
    );
    expect(form.input).toBeUndefined();
  });

  it("reports every problem together", () => {
    const form = newSessionForm(
      draft({ message: "", projectId: "", title: "a".repeat(81) }),
      { projects: PROJECTS },
      true,
    );
    expect(Object.keys(form.problems)).toStrictEqual([
      "message",
      "project",
      "title",
    ]);
  });

  it("hides the harness selector without harnesses from the Node", () => {
    const refused = newSessionForm(draft({ harnessId: "harness-a" }), {
      projects: PROJECTS,
    });
    expect(refused.harnesses).toBeUndefined();
    expect(refused.input?.session).toStrictEqual({});
    const empty = newSessionForm(draft(), {
      harnesses: [],
      projects: PROJECTS,
    });
    expect(empty.harnesses).toBeUndefined();
  });

  it("offers the Node's harnesses and sends the one picked as the executor", () => {
    const form = newSessionForm(
      draft({ harnessId: "harness-b", title: "Fix" }),
      { harnesses: HARNESSES, projects: PROJECTS },
    );
    expect(form.harnesses).toBe(HARNESSES);
    expect(form.input).toStrictEqual({
      projectId: ONE.id,
      session: { executor: "harness-b", title: "Fix" },
      split: "whole",
      text: "Fix the build",
    });
  });

  it("leaves the executor to the Node when none is picked, or the pick is no longer listed", () => {
    const data = { harnesses: HARNESSES, projects: PROJECTS };
    expect(newSessionForm(draft(), data).input?.session).toStrictEqual({});
    expect(
      newSessionForm(draft({ harnessId: "harness-gone" }), data).input?.session,
    ).toStrictEqual({});
  });
});

const PLAN: SessionCreationPlan = {
  items: [
    {
      commands: {
        create: "command_create",
        send: "command_send",
        start: "command_start",
      },
      index: 0,
      line: 1,
      task: "Fix the build",
    },
  ],
  refusals: [],
  session: {},
  workspaceId: "workspace_one",
};

const outcome = (
  fields: Partial<SessionCreationOutcome> = {},
): SessionCreationOutcome => ({
  index: 0,
  receipts: {},
  sent: {},
  stage: "pending",
  ...fields,
});

const refusal = (
  operationId: NonNullable<SessionCreationOutcome["error"]>["operationId"],
  fields: Partial<NonNullable<SessionCreationOutcome["error"]>> = {},
): NonNullable<SessionCreationOutcome["error"]> => ({
  ["_tag"]: "MaiaError",
  kind: "refused",
  operationId,
  retryable: false,
  ...fields,
});

const SEND = {
  commandId: "command_send",
  expectedRevision: "3",
  input: { text: "Fix the build", type: "text" as const },
  sessionId: "session_one",
};

describe("the run a press starts", () => {
  const refused: Attempt = {
    input: input({ session: { title: "Fix" } }),
    outcome: outcome({
      error: refusal("session.create"),
      stage: "refused",
    }),
    plan: PLAN,
  };

  it("starts over on a first press and runs nothing while the form is invalid", () => {
    expect(nextRun(undefined, input())).toStrictEqual({ input: input() });
    expect(nextRun()).toBeUndefined();
    expect(nextRun(refused)).toBeUndefined();
  });

  it("picks the last attempt up for the same input, with its plan and outcome", () => {
    const same = input({ session: { title: "Fix" } });
    const next = nextRun(refused, same);
    expect(next?.resume).toBe(refused);
    expect(next?.resume?.plan.items[0]?.commands).toStrictEqual({
      create: "command_create",
      send: "command_send",
      start: "command_start",
    });
    expect(next?.input).toBe(same);
  });

  it("starts over for a changed input when the last run made no Session", () => {
    const changes: readonly NewSessionInput[] = [
      input({ projectId: TWO.id, session: { title: "Fix" } }),
      input({ session: {} }),
      input({ session: { executor: "harness-a", title: "Fix" } }),
      input({ session: { title: "Fix" }, text: "Another task" }),
    ];
    changes.forEach((changed) => {
      expect(nextRun(refused, changed)).toStrictEqual({ input: changed });
    });
  });

  it("runs the same attempt again, whatever the form holds, once a Session may exist", () => {
    const made: Attempt = {
      input: input(),
      outcome: outcome({
        error: refusal("session.start"),
        sessionId: "session_one",
        stage: "refused",
      }),
      plan: PLAN,
    };
    expect(nextRun(made, input({ text: "Another task" }))).toStrictEqual({
      input: made.input,
      resume: made,
    });
    expect(nextRun(made)).toStrictEqual({
      input: made.input,
      resume: made,
    });
  });
});

const attempt = (last?: SessionCreationOutcome): Attempt => ({
  input: input(),
  ...(last === undefined ? {} : { outcome: last }),
  plan: PLAN,
});

describe("whether a Session may exist", () => {
  it("is false before a run, after a plan alone and after a refused create", () => {
    expect(sessionMayExist()).toBe(false);
    expect(sessionMayExist(attempt())).toBe(false);
    expect(
      sessionMayExist(
        attempt(
          outcome({ error: refusal("session.create"), stage: "refused" }),
        ),
      ),
    ).toBe(false);
  });

  it("is true once the Node named a Session, and when it did not answer a step", () => {
    expect(
      sessionMayExist(
        attempt(outcome({ sessionId: "session_one", stage: "refused" })),
      ),
    ).toBe(true);
    expect(
      sessionMayExist(
        attempt(
          outcome({
            error: refusal("session.create", { kind: "outcome_unknown" }),
            stage: "unknown",
          }),
        ),
      ),
    ).toBe(true);
  });
});

describe("the step in flight", () => {
  it("has words for every step", () => {
    expect(STEP_TEXT).toStrictEqual({
      creating: "Creating the Session…",
      preparing: "Reading the Project's Workspace…",
      resuming: "Picking up where the last try stopped…",
      sending: "Sending the first message…",
      starting: "Starting the Session…",
      waiting: "Waiting for the Session to run…",
    });
  });

  it("reads the plan as in the making before the SDK publishes an outcome", () => {
    expect(runningStep()).toBe("preparing");
  });

  it("follows every stage the SDK publishes on a first run", () => {
    expect(runningStep(outcome({ stage: "pending" }))).toBe("creating");
    expect(runningStep(outcome({ stage: "created" }))).toBe("starting");
    expect(runningStep(outcome({ stage: "started" }))).toBe("waiting");
    expect(runningStep(outcome({ stage: "running" }))).toBe("sending");
    expect(runningStep(outcome({ stage: "sent" }))).toBe("sending");
  });

  it("reads a retry as picking up until the Node answers again, and skips the wait for a turn already sent", () => {
    expect(
      runningStep(
        outcome({ error: refusal("session.start"), stage: "refused" }),
      ),
    ).toBe("resuming");
    expect(runningStep(outcome({ stage: "refused" }))).toBe("resuming");
    expect(runningStep(outcome({ stage: "unknown" }))).toBe("resuming");
    expect(
      runningStep(outcome({ sent: { send: SEND }, stage: "started" })),
    ).toBe("sending");
  });
});

describe("the failure of a run", () => {
  it("names the step of every operation the SDK reports", () => {
    const steps = (
      ["session.create", "session.start", "session.show", "turn.send"] as const
    ).map(
      (operationId) =>
        failureOf(
          input(),
          outcome({ error: refusal(operationId), stage: "refused" }),
        ).step,
    );
    expect(steps).toStrictEqual([
      "Creating the Session failed.",
      "Starting the Session failed.",
      "The Session did not run.",
      "Sending the first message failed.",
    ]);
    expect(planFailure("No Workspace.")).toStrictEqual({
      step: FAILED_STEP["workspace.list"],
      text: "No Workspace.",
    });
    expect(FAILED_STEP["workspace.list"]).toBe(
      "Reading the Project's Workspace failed.",
    );
  });

  it("keeps the Node's words before any other", () => {
    const failed = outcome({
      error: refusal("session.show", {
        code: "session_failed",
        failure: { code: "worker_start_failed", message: "It did not start." },
      }),
      stage: "refused",
    });
    expect(failureOf(input(), failed, "The Node's own words.").text).toBe(
      "The Node's own words.",
    );
  });

  it("shows why a Session that never ran failed, then the state it stayed in", () => {
    expect(
      failureOf(
        input(),
        outcome({
          error: refusal("session.show", {
            code: "session_failed",
            failure: {
              code: "worker_start_failed",
              message: "It did not start.",
            },
          }),
          stage: "refused",
        }),
      ).text,
    ).toBe("It did not start.");
    expect(
      failureOf(
        input(),
        outcome({
          error: refusal("session.show", { code: "session_starting" }),
          stage: "refused",
        }),
      ).text,
    ).toBe("The Session is starting, not running.");
  });

  it("says the Node gave no reason when nothing names one", () => {
    expect(
      failureOf(
        input(),
        outcome({
          error: refusal("turn.send", { code: "revision_conflict" }),
          stage: "refused",
        }),
      ).text,
    ).toBe(NO_REASON);
    expect(failureOf(input(), outcome({ stage: "refused" }))).toStrictEqual({
      step: "Creating the Session failed.",
      text: NO_REASON,
    });
  });

  it("names the Session the Node made, in the input's Project, and none before it made one", () => {
    expect(
      failureOf(
        input({ projectId: TWO.id }),
        outcome({
          error: refusal("turn.send"),
          sessionId: "session_one",
          stage: "refused",
        }),
      ).session,
    ).toStrictEqual({ projectId: TWO.id, sessionId: "session_one" });
    expect(
      failureOf(
        input(),
        outcome({ error: refusal("session.create"), stage: "refused" }),
      ).session,
    ).toBeUndefined();
  });

  it("has words for a run that stopped outside any step", () => {
    expect(stoppedRun()).toStrictEqual({
      step: "The run stopped.",
      text: NO_REASON,
    });
    expect(stoppedRun("The request was cancelled.").text).toBe(
      "The request was cancelled.",
    );
  });
});

describe("the attempt a state keeps", () => {
  it("is the one of a stopped run, and none otherwise", () => {
    const attempt: Attempt = { input: input(), plan: PLAN };
    expect(
      keptAttempt({ attempt, failure: stoppedRun(), status: "failed" }),
    ).toBe(attempt);
    expect(
      keptAttempt({ failure: stoppedRun(), status: "failed" }),
    ).toBeUndefined();
    expect(keptAttempt({ status: "idle" })).toBeUndefined();
    expect(
      keptAttempt({ status: "running", step: "creating" }),
    ).toBeUndefined();
  });
});
