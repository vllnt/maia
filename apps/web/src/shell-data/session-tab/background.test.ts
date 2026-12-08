import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import {
  methodOf,
  parametersOf,
  sentOf,
} from "../../testing/session-command-fixtures";

import {
  confirmJobStop,
  previewJobStop,
  readBackgroundJobs,
  readRunningJobs,
} from "./background";

const AT = "2026-12-07T10:00:00.000Z";
const VALID_UNTIL = "2999-01-01T00:00:30.000Z";
const SESSION = "session_one";
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const REFUSAL = "The job ended before the stop.";

const job = (id: string, state: string, fields: object = {}) => ({
  id,
  kind: "shell",
  label: `Job ${id}`,
  marked: false,
  startedAt: AT,
  state,
  stoppable: false,
  ...(state === "running" ? {} : { endedAt: AT }),
  ...fields,
});

const LIST = {
  jobs: [
    job("job_watch", "running", { marked: true, stoppable: true }),
    job("job_build", "running"),
    job("job_old", "completed"),
  ],
  method: "session.background.list",
  observed: true,
  observedAt: AT,
  sessionId: SESSION,
};

const receiptOf = (commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: AT,
  eventCursor: "4",
  method: "session.background.cancel.confirm",
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: SESSION, type: "session-background" },
  updatedAt: AT,
});

/**
 * A Node whose Session runs `LIST`: it seals a preview of the stop of any
 * running, stoppable job, takes the confirmation, and refuses the rest with
 * `REFUSAL`, so a test reads what the page sent and what it says.
 */
const nodeOf = (refuse: readonly string[] = []) =>
  fakePage((sent: Sent) => {
    const method = methodOf(sent);
    const parameters = parametersOf(sent);
    if (refuse.includes(method))
      return failedWith(sent, { code: "storage_conflict", message: REFUSAL });
    switch (method) {
      case "session.background.list":
        return succeeded(sent, LIST);
      case "session.background.cancel.preview":
        return succeeded(sent, {
          commandId: parameters.commandId,
          inputDigest: DIGEST,
          job: LIST.jobs[0],
          jobId: parameters.jobId,
          method,
          proof: PROOF,
          sessionId: SESSION,
          validUntil: VALID_UNTIL,
        });
      case "session.background.cancel.confirm":
        return succeeded(sent, {
          commandId: parameters.commandId,
          delivery: "new",
          jobId: parameters.jobId,
          method,
          receipt: receiptOf(String(parameters.commandId)),
          sessionId: SESSION,
        });
      default:
        return failedWith(sent, { code: "storage_conflict", message: REFUSAL });
    }
  });

type Page = ReturnType<typeof fakePage>;

const run = <TValue, TError>(
  page: Page,
  program: Effect.Effect<TValue, TError, Connection>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.match({
        onFailure: (failure) => ({ failure }),
        onSuccess: (value) => ({ value }),
      }),
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

describe("reading a Session's background jobs", () => {
  it("lists the jobs the Node reports, and counts the running ones for a row", async () => {
    const page = nodeOf();
    expect(await run(page, readBackgroundJobs(SESSION))).toMatchObject({
      value: { jobs: LIST.jobs, observed: true },
    });
    expect(await run(page, readRunningJobs(SESSION))).toEqual({ value: 2 });
    expect(sentOf(page, "session.background.list")).toEqual([
      { sessionId: SESSION },
      { sessionId: SESSION },
    ]);
  });
});

describe("stopping one background job", () => {
  it("previews the stop of the job asked, then confirms that preview under its own command id", async () => {
    const page = nodeOf();
    const preview = await run(page, previewJobStop(SESSION, "job_watch"));
    if (!("value" in preview)) throw new Error("The preview failed.");
    expect(preview.value.job).toMatchObject({ id: "job_watch", marked: true });
    const [asked] = sentOf(page, "session.background.cancel.preview");
    expect(asked).toMatchObject({ jobId: "job_watch", sessionId: SESSION });

    expect(await run(page, confirmJobStop(preview.value))).toMatchObject({
      value: { delivery: "new", jobId: "job_watch" },
    });
    expect(sentOf(page, "session.background.cancel.confirm")).toEqual([
      {
        commandId: asked?.commandId,
        inputDigest: DIGEST,
        jobId: "job_watch",
        proof: PROOF,
        sessionId: SESSION,
        validUntil: VALID_UNTIL,
      },
    ]);
  });

  it("passes the Node's refusal of a preview or a confirmation on in its words", async () => {
    expect(
      await run(
        nodeOf(["session.background.cancel.preview"]),
        previewJobStop(SESSION, "job_watch"),
      ),
    ).toMatchObject({ failure: { text: REFUSAL } });

    const page = nodeOf(["session.background.cancel.confirm"]);
    const preview = await run(page, previewJobStop(SESSION, "job_watch"));
    if (!("value" in preview)) throw new Error("The preview failed.");
    expect(await run(page, confirmJobStop(preview.value))).toMatchObject({
      failure: { text: REFUSAL },
    });
  });
});
