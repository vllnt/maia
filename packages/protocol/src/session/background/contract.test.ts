import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../../session-guard/index.js";

import {
  MAX_SESSION_BACKGROUND_JOBS,
  MAX_SESSION_BACKGROUND_LABEL_LENGTH,
  SESSION_BACKGROUND_TARGET_TYPE,
  sessionBackgroundCancelConfirmParametersSchema,
  sessionBackgroundCancelConfirmResultSchema,
  sessionBackgroundCancelPreviewResultSchema,
  sessionBackgroundJobSchema,
  sessionBackgroundListResultSchema,
  sessionBackgroundMarkParametersSchema,
  sessionBackgroundMarkResultSchema,
} from "./contract.js";

const at = "2026-12-07T23:00:00.000Z";
const running = {
  id: "task_01",
  kind: "shell",
  label: "sleep 60; echo done",
  marked: true,
  startedAt: at,
  state: "running",
  stoppable: true,
} as const;
const ended = {
  ...running,
  endedAt: "2026-12-07T23:01:00.000Z",
  marked: false,
  state: "completed",
  stoppable: false,
} as const;
const receipt = (method: string, target = "session_01") => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_bg_01",
  createdAt: at,
  eventCursor: "40",
  method,
  receiptId: "receipt_bg_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: SESSION_BACKGROUND_TARGET_TYPE },
  updatedAt: at,
});
const confirmation = {
  inputDigest: "a".repeat(64),
  proof: "b".repeat(43),
  validUntil: "2026-12-07T23:00:30.000Z",
};
const command = {
  commandId: "command_bg_01",
  jobId: "task_01",
  sessionId: "session_01",
};

const policy = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((operation) => operation.method === method);

describe("Session background jobs protocol", () => {
  it("lists a Session's jobs with their kind, label, start, state, mark and stop", () => {
    const result = {
      jobs: [running, ended],
      method: "session.background.list",
      observed: true,
      observedAt: at,
      sessionId: "session_01",
    };
    expect(sessionBackgroundListResultSchema.parse(result)).toEqual(result);
    expect(localNodeSuccessResultSchema.safeParse(result).success).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.background.list",
        parameters: { sessionId: "session_01" },
      }).success,
    ).toBe(true);
  });

  it("refuses a job that claims an end while running, a stop once ended, a bad label and too many jobs", () => {
    [
      { ...running, endedAt: at },
      { ...ended, endedAt: undefined },
      { ...ended, stoppable: true },
      { ...running, label: "" },
      {
        ...running,
        label: "x".repeat(MAX_SESSION_BACKGROUND_LABEL_LENGTH + 1),
      },
      { ...running, label: "line\nbreak" },
      { ...running, kind: "daemon" },
      { ...running, extra: true },
    ].forEach((job) => {
      expect(sessionBackgroundJobSchema.safeParse(job).success).toBe(false);
    });
    const list = (jobs: readonly unknown[], observed = true) => ({
      jobs,
      method: "session.background.list",
      observed,
      observedAt: at,
      sessionId: "session_01",
    });
    expect(
      sessionBackgroundListResultSchema.safeParse(
        list(
          Array.from(
            { length: MAX_SESSION_BACKGROUND_JOBS + 1 },
            () => running,
          ),
        ),
      ).success,
    ).toBe(false);
    expect(
      sessionBackgroundListResultSchema.safeParse(list([running], false))
        .success,
    ).toBe(false);
    expect(
      sessionBackgroundListResultSchema.safeParse(list([], false)).success,
    ).toBe(true);
  });

  it("marks one job of a Session under a receipt for that Session's background stream", () => {
    expect(sessionBackgroundMarkParametersSchema.parse(command)).toEqual(
      command,
    );
    expect(
      sessionBackgroundMarkParametersSchema.safeParse({ ...command, jobId: "" })
        .success,
    ).toBe(false);
    const result = {
      ...command,
      delivery: "new",
      method: "session.background.mark",
      receipt: receipt("session.background.mark"),
    };
    expect(sessionBackgroundMarkResultSchema.parse(result)).toEqual(result);
    expect(localNodeSuccessResultSchema.safeParse(result).success).toBe(true);
    [
      { ...result, receipt: receipt("session.background.mark", "session_02") },
      { ...result, receipt: receipt("session.background.cancel.confirm") },
      {
        ...result,
        receipt: {
          ...receipt("session.background.mark"),
          target: { id: "session_01", type: "session" },
        },
      },
    ].forEach((value) => {
      expect(sessionBackgroundMarkResultSchema.safeParse(value).success).toBe(
        false,
      );
    });
  });

  it("previews the stop of a running, stoppable job and confirms that exact preview", () => {
    const preview = {
      ...command,
      ...confirmation,
      job: running,
      method: "session.background.cancel.preview",
    };
    expect(sessionBackgroundCancelPreviewResultSchema.parse(preview)).toEqual(
      preview,
    );
    [
      { ...preview, job: ended },
      { ...preview, job: { ...running, stoppable: false } },
      { ...preview, jobId: "task_02" },
      { ...preview, proof: "short" },
    ].forEach((value) => {
      expect(
        sessionBackgroundCancelPreviewResultSchema.safeParse(value).success,
      ).toBe(false);
    });
    expect(
      sessionBackgroundCancelConfirmParametersSchema.safeParse({
        ...command,
        ...confirmation,
      }).success,
    ).toBe(true);
    expect(
      sessionBackgroundCancelConfirmParametersSchema.safeParse(command).success,
    ).toBe(false);
    const confirmed = {
      ...command,
      delivery: "duplicate",
      method: "session.background.cancel.confirm",
      receipt: receipt("session.background.cancel.confirm"),
    };
    expect(sessionBackgroundCancelConfirmResultSchema.parse(confirmed)).toEqual(
      confirmed,
    );
    expect(
      sessionBackgroundCancelConfirmResultSchema.safeParse({
        ...confirmed,
        receipt: receipt("session.background.mark"),
      }).success,
    ).toBe(false);
  });

  it("keeps the stop behind a person's or a parent's confirmation and the mark to the Session itself", () => {
    expect(policy("session.background.cancel.confirm")?.policy).toMatchObject({
      confirmation: "trusted-client-required",
      receipt: "required",
      risk: "destructive",
    });
    expect(policy("session.background.mark")?.projections).toMatchObject({
      cli: false,
      coordinator: false,
      paired: false,
    });
    expect(SESSION_ROLE_OPERATIONS.worker).toEqual(
      expect.arrayContaining([
        "session.background.list",
        "session.background.mark",
      ]),
    );
    expect(SESSION_ROLE_OPERATIONS.worker).not.toContain(
      "session.background.cancel.confirm",
    );
    expect(SESSION_ROLE_OPERATIONS.orchestrator).toEqual(
      expect.arrayContaining([
        "session.background.cancel.confirm",
        "session.background.cancel.preview",
      ]),
    );
  });
});
