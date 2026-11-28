import type { RoutineCreatePreviewResult } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  Connection,
  makeConnection,
  type WriteFailure,
} from "../../connection";
import type { RoutineDraft } from "../../preview-shell/routines";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import {
  confirmCreate,
  createInputOf,
  createReceipt,
  createReview,
  previewCreate,
} from "./create";

const NOW = Date.parse("2026-11-27T10:00:00.000Z");
/** An Agent id as the Node writes it: 32 hex digits. */
const AGENT_ID = `agent_${"e".repeat(32)}`;

const DRAFT: RoutineDraft = {
  at: "",
  cron: " 0 9 * * 1-5 ",
  event: "",
  everyMinutes: "60",
  mode: "new",
  name: "  Nightly triage ",
  paused: false,
  precheck: "",
  precheckSeconds: "60",
  projectId: "project_web",
  prompt: " Triage the new issues. ",
  runner: { agentId: AGENT_ID, kind: "agent" },
  scheduleKind: "cron",
  startsAt: "",
  timezone: "Europe/Paris",
};

const inputOf = (draft: RoutineDraft) => {
  const built = createInputOf(draft, NOW);
  if (!built.ok) throw new Error(built.problem);
  return built.input;
};

describe("the New Routine form's request", () => {
  it("sends an Agent's cron Routine with only the fields the person set, trimmed", () => {
    expect(inputOf(DRAFT)).toEqual({
      name: "Nightly triage",
      schedule: { expression: "0 9 * * 1-5", timezone: "Europe/Paris" },
      template: {
        agentId: AGENT_ID,
        projectId: "project_web",
        prompt: "Triage the new issues.",
      },
    });
  });

  it("sends an executor's Session, never an Agent's mode", () => {
    expect(
      inputOf({
        ...DRAFT,
        runner: { executor: "codex", kind: "executor" },
      }).template,
    ).toEqual({
      executor: "codex",
      projectId: "project_web",
      prompt: "Triage the new issues.",
    });
    expect(inputOf({ ...DRAFT, mode: "continue" }).template).toMatchObject({
      agentId: AGENT_ID,
      mode: "continue",
    });
  });

  it("starts an interval now unless the person picked its first fire", () => {
    expect(
      inputOf({ ...DRAFT, everyMinutes: "90", scheduleKind: "interval" })
        .schedule,
    ).toEqual({ everyMinutes: 90, startsAt: "2026-11-27T10:00:00.000Z" });
    expect(
      inputOf({
        ...DRAFT,
        scheduleKind: "interval",
        startsAt: "2026-12-01T08:00",
      }).schedule,
    ).toEqual({
      everyMinutes: 60,
      startsAt: new Date("2026-12-01T08:00").toISOString(),
    });
  });

  it("sends a once instant and an event kind as typed", () => {
    expect(
      inputOf({ ...DRAFT, at: "2026-12-24T18:00", scheduleKind: "once" })
        .schedule,
    ).toEqual({ at: new Date("2026-12-24T18:00").toISOString() });
    expect(
      inputOf({ ...DRAFT, event: " session.completed ", scheduleKind: "event" })
        .schedule,
    ).toEqual({ event: "session.completed" });
  });

  it("sends paused and a precheck from More only when set", () => {
    expect(
      inputOf({
        ...DRAFT,
        paused: true,
        precheck: " /bin/sh  scripts/check.sh ",
        precheckSeconds: "30",
      }),
    ).toMatchObject({
      paused: true,
      precheck: {
        command: ["/bin/sh", "scripts/check.sh"],
        timeoutSeconds: 30,
      },
    });
  });

  it("sends nothing while the draft misses what the form must name", () => {
    expect(createInputOf({ ...DRAFT, projectId: "" }, NOW)).toEqual({
      ok: false,
      problem: "Pick the Project the Routine runs in.",
    });
  });
});

const payloadOf = (sent: Sent): object => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return payload;
};

/** The parameters of one request the page sent. */
const parametersOf = (sent: Sent): object => {
  const parameters: unknown = Reflect.get(payloadOf(sent), "parameters");
  if (typeof parameters !== "object" || parameters === null)
    throw new Error("The page sent no parameters.");
  return parameters;
};

const ROUTINE_ID = `routine_${"a".repeat(32)}`;
const PREVIEW: RoutineCreatePreviewResult = {
  actorId: "actor_operator",
  commandId: "command_create_one",
  expiresAt: "2026-11-27T10:05:00.000Z",
  inputDigest: `sha256:${"b".repeat(64)}`,
  issuedAt: "2026-11-27T10:00:00.000Z",
  method: "routine.create.preview",
  name: "Nightly triage",
  nextFires: ["2026-11-30T08:00:00.000Z", "2026-12-01T08:00:00.000Z"],
  proof: "c".repeat(43),
  routineId: ROUTINE_ID,
  schedule: { expression: "0 9 * * 1-5", timezone: "Europe/Paris" },
  template: {
    agentId: AGENT_ID,
    projectId: "project_web",
    prompt: "Triage the new issues.",
  },
};

/** Runs a create step against a Node that answers `answer`; the failure and what the page sent. */
const refusedWith = async <TValue>(
  program: Effect.Effect<TValue, WriteFailure, Connection>,
  answer: (sent: Sent) => Response,
) => {
  const page = fakePage(answer);
  const failure = await Effect.runPromise(
    program.pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { failure, sent: page.sent.map(payloadOf) };
};

const LIMIT = "Project project_web already has 20 routines; disable one first.";

describe("the New Routine form's Node flow", () => {
  it("asks the Node for a preview with the draft's input, and shows a refusal in plain words", async () => {
    const { failure, sent } = await refusedWith(previewCreate(DRAFT), (asked) =>
      failedWith(asked, { code: "routine_limit_reached", message: LIMIT }),
    );
    const [payload = {}] = sent;
    expect(Reflect.get(payload, "method")).toBe("routine.create.preview");
    expect(Reflect.get(payload, "parameters")).toMatchObject(inputOf(DRAFT));
    // The limit is the Node's: the page says it plainly and folds the Node's own words.
    expect(failure.text).toBe(
      "This Project holds as many Routines as the Node allows. Disable one, then try again.",
    );
    expect(failure.detail).toBe(LIMIT);
  });

  it("sends nothing for a draft that misses a field", async () => {
    const { failure, sent } = await refusedWith(
      previewCreate({ ...DRAFT, name: "" }),
      (asked) => succeeded(asked, PREVIEW),
    );
    expect(failure.text).toBe("Name the Routine.");
    expect(sent).toHaveLength(0);
  });

  it("confirms the previewed input under the preview's command, digest and proof", async () => {
    const { failure, sent } = await refusedWith(
      confirmCreate(PREVIEW),
      (asked) =>
        failedWith(asked, { code: "storage_conflict", message: "Stop here." }),
    );
    // A refusal with no plainer words reads as the Node said it.
    expect(failure).toMatchObject({ text: "Stop here." });
    expect(failure.detail).toBeUndefined();
    const [payload = {}] = sent;
    expect(Reflect.get(payload, "method")).toBe("routine.create.confirm");
    expect(Reflect.get(payload, "parameters")).toEqual({
      commandId: PREVIEW.commandId,
      inputDigest: PREVIEW.inputDigest,
      name: PREVIEW.name,
      proof: PREVIEW.proof,
      schedule: PREVIEW.schedule,
      template: PREVIEW.template,
    });
  });

  it("hands on the Node's preview, with the id and next fires it binds", async () => {
    // The Node echoes the input it previews, under the command the page opened.
    const page = fakePage((asked) =>
      succeeded(asked, {
        ...PREVIEW,
        ...parametersOf(asked),
      }),
    );
    const preview = await Effect.runPromise(
      previewCreate(DRAFT).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(preview.routineId).toBe(ROUTINE_ID);
    expect(preview.nextFires).toEqual(PREVIEW.nextFires);
  });
});

describe("the New Routine form's words", () => {
  it("repeats what the Node would create and its next fires", () => {
    const review = createReview(
      { ...PREVIEW, paused: true },
      { project: "Web", runner: "Manager" },
    );
    expect(review.title).toBe("Create Nightly triage?");
    expect(review.confirm).toBe("Create Routine");
    expect(review.description).toBe(
      '"Nightly triage" runs Manager in Web, Every weekday at 09:00, Europe/Paris. Next fires: 2026-11-30 08:00 UTC, 2026-12-01 08:00 UTC. It starts paused: it fires after a resume. Nothing is created until you confirm.',
    );
  });

  it("names the receipt, and a retry's as already done", () => {
    const result = {
      delivery: "new" as const,
      receipt: { receiptId: "receipt_one" },
      routine: { name: "Nightly triage", state: "active" as const },
    };
    expect(createReceipt(result)).toBe(
      "Nightly triage is created. Receipt receipt_one.",
    );
    expect(createReceipt({ ...result, delivery: "duplicate" })).toBe(
      "Already done: Nightly triage is created. Receipt receipt_one.",
    );
  });
});
