import type { DatabaseSync } from "node:sqlite";

import { MAX_LIVE_ROUTINES_PER_PROJECT, type Routine } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listEvents } from "../storage/journal/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
} from "../testing/database.js";

import type { RoutineRequest, RoutineResult } from "./contract.js";
import { claimDueFires } from "./fires.js";
import type { RoutineStoreContext } from "./preview.js";
import { executeRoutineStoreRequest } from "./store.js";

const actorId = "actor_local_user";
const template = {
  executor: "claude-code",
  projectId: "project_01",
  prompt: "Summarize yesterday's merged pull requests.",
} as const;
const schedule = { expression: "*/15 * * * *", timezone: "UTC" } as const;
let clock = 0;
/** One strictly increasing second per call keeps every write ordered. */
const tick = (): string =>
  new Date(
    Date.parse("2026-10-01T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();

const run = (
  database: DatabaseSync,
  request: RoutineRequest,
  now = tick(),
): RoutineResult => {
  const context: RoutineStoreContext = { actorId, database, now };
  return executeRoutineStoreRequest(context, request);
};

const preview = (
  database: DatabaseSync,
  commandId: string,
  overrides: {
    readonly paused?: boolean;
    readonly schedule?:
      typeof schedule | { expression: string; timezone: string };
    readonly template?: Record<string, string> | typeof template;
  } = {},
) => {
  const result = run(database, {
    method: "routine.create.preview",
    parameters: {
      commandId,
      name: "Morning digest",
      ...(overrides.paused === undefined ? {} : { paused: overrides.paused }),
      schedule: overrides.schedule ?? schedule,
      template: (overrides.template ?? template) as typeof template,
    },
  });
  if (result.method !== "routine.create.preview") throw new Error("preview");
  return result;
};

const confirmRequest = (value: ReturnType<typeof preview>): RoutineRequest => ({
  method: "routine.create.confirm",
  parameters: {
    commandId: value.commandId,
    inputDigest: value.inputDigest,
    name: value.name,
    ...(value.paused === undefined ? {} : { paused: value.paused }),
    proof: value.proof,
    schedule: value.schedule,
    template: value.template,
  },
});

const create = (
  database: DatabaseSync,
  commandId: string,
  overrides: Parameters<typeof preview>[2] = {},
) => {
  const result = run(
    database,
    confirmRequest(preview(database, commandId, overrides)),
  );
  if (result.method !== "routine.create.confirm") throw new Error("confirm");
  return result;
};

const nextFireAt = (database: DatabaseSync): unknown =>
  database.prepare("SELECT next_fire_at AS value FROM routines").get()?.value;

type TransitionInput = {
  commandId: string;
  expectedRevision: string;
  routineId: string;
};

const transition = (
  database: DatabaseSync,
  method: "routine.pause" | "routine.resume",
  input: TransitionInput,
) => {
  const result = run(database, { method, parameters: input });
  if (result.method !== method) throw new Error(method);
  return result;
};

const previewDisable = (
  database: DatabaseSync,
  input: TransitionInput,
  now?: string,
) => {
  const result = run(
    database,
    { method: "routine.disable.preview", parameters: input },
    now,
  );
  if (result.method !== "routine.disable.preview") throw new Error("preview");
  return result;
};

const disableRequest = (
  value: ReturnType<typeof previewDisable>,
): Extract<RoutineRequest, { method: "routine.disable.confirm" }> => ({
  method: "routine.disable.confirm",
  parameters: {
    commandId: value.commandId,
    expectedRevision: value.expectedRevision,
    inputDigest: value.inputDigest,
    proof: value.proof,
    routineId: value.routineId,
  },
});

const disabling = (commandId: string, routine: Routine) => ({
  commandId,
  expectedRevision: routine.revision,
  routineId: routine.id,
});

/** Disables through its preview and confirmation, as the Node requires. */
const disable = (database: DatabaseSync, input: TransitionInput) => {
  const result = run(database, disableRequest(previewDisable(database, input)));
  if (result.method !== "routine.disable.confirm") throw new Error("confirm");
  return result;
};

const conflict = expect.objectContaining({ code: "storage_conflict" });

describe("routine store", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
  });
  afterEach(() => {
    database.close();
  });

  it("previews the next fires and creates an active routine on confirmation", () => {
    const previewed = preview(database, "command_routine_create");
    expect(previewed.nextFires).toHaveLength(3);
    const created = create(database, "command_routine_create_2");
    expect(created.routine).toMatchObject({
      confirmedBy: actorId,
      revision: "1",
      schedule,
      state: "active",
    });
    expect(created.routine.nextFireAt).toBeDefined();
    expect(created.receipt.commandId).toBe("command_routine_create_2");
    expect(
      listEvents(database, { afterCursor: "0", limit: 100 }).map(
        (event) => event.eventType,
      ),
    ).toContain("routine.created");
  });

  it("creates a paused routine that never fires until it is resumed", () => {
    const previewed = preview(database, "command_routine_paused", {
      paused: true,
    });
    expect(previewed).toMatchObject({ paused: true });
    expect(previewed.nextFires).toHaveLength(3);
    const created = run(database, confirmRequest(previewed));
    if (created.method !== "routine.create.confirm") throw new Error("shape");
    expect(created.routine).toMatchObject({ revision: "1", state: "paused" });
    expect(created.routine.nextFireAt).toBeUndefined();
    expect(
      claimDueFires(database, "2026-10-02T00:00:00.000Z", 32).claimed,
    ).toHaveLength(0);
    const resumed = transition(database, "routine.resume", {
      commandId: "command_routine_paused_resume",
      expectedRevision: "1",
      routineId: created.routine.id,
    });
    expect(resumed.routine.state).toBe("active");
    expect(resumed.routine.nextFireAt).toBeDefined();
  });

  it("resumes after days of pause without catching up, and still folds a later outage into one fire", () => {
    const created = create(database, "command_routine_catch_up");
    const paused = transition(database, "routine.pause", {
      commandId: "command_routine_catch_up_pause",
      expectedRevision: "1",
      routineId: created.routine.id,
    });
    const resumeAt = "2026-10-03T10:30:00.000Z";
    const resumed = run(
      database,
      {
        method: "routine.resume",
        parameters: {
          commandId: "command_routine_catch_up_resume",
          expectedRevision: paused.routine.revision,
          routineId: created.routine.id,
        },
      },
      resumeAt,
    );
    if (resumed.method !== "routine.resume") throw new Error("resume");
    expect(resumed.routine.nextFireAt).toBe("2026-10-03T10:45:00.000Z");
    expect(claimDueFires(database, resumeAt, 32).claimed).toEqual([]);
    expect(
      claimDueFires(database, "2026-10-03T10:44:59.999Z", 32).claimed,
    ).toEqual([]);
    expect(
      claimDueFires(database, "2026-10-03T11:50:30.000Z", 32).claimed.map(
        (fire) => fire.scheduledAt,
      ),
    ).toEqual(["2026-10-03T11:45:00.000Z"]);
  });

  it("claims the latest slot after a restart inside the hour a clock change repeats", () => {
    create(database, "command_routine_fold", {
      schedule: { expression: "*/15 * * * *", timezone: "Europe/Paris" },
    });
    database.exec(
      "UPDATE routines SET next_fire_at = '2026-10-25T00:00:00.000Z'",
    );
    expect(
      claimDueFires(database, "2026-10-25T00:00:00.000Z", 32).claimed.map(
        (fire) => fire.scheduledAt,
      ),
    ).toEqual(["2026-10-25T00:00:00.000Z"]);
    expect(nextFireAt(database)).toBe("2026-10-25T00:15:00.000Z");
    database.exec(
      "UPDATE routine_fires SET outcome = 'failed', reason = 'launch_failed'",
    );
    const restarted = claimDueFires(database, "2026-10-25T01:00:00.000Z", 32);
    expect(restarted.failed).toEqual([]);
    expect(restarted.claimed.map((fire) => fire.scheduledAt)).toEqual([
      "2026-10-25T00:45:00.000Z",
    ]);
    expect(nextFireAt(database)).toBe("2026-10-25T02:00:00.000Z");
  });

  it("claims the other routines when one claim fails, and reports the failure", () => {
    const wedged = create(database, "command_routine_wedged");
    const healthy = create(database, "command_routine_healthy");
    const due = wedged.routine.nextFireAt ?? "";
    database
      .prepare(
        `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
           reason, recorded_at, updated_at)
         VALUES (?, ?, ?, 'failed', 'held', ?, ?)`,
      )
      .run(`fire_${"e".repeat(32)}`, wedged.routine.id, due, due, due);
    const claims = claimDueFires(database, due, 32);
    expect(claims.claimed.map((fire) => fire.routineId)).toEqual([
      healthy.routine.id,
    ]);
    expect(claims.failed).toEqual([
      { code: "storage_failed", routineId: wedged.routine.id },
    ]);
    expect(
      database.prepare("SELECT count(*) AS value FROM routine_fires").get()
        ?.value,
    ).toBe(2);
  });

  it("binds the initial state to the confirmation", () => {
    const request = confirmRequest(
      preview(database, "command_routine_paused_bound", { paused: true }),
    );
    if (request.method !== "routine.create.confirm") throw new Error("shape");
    const { paused: _paused, ...rest } = request.parameters;
    expect(() => run(database, { ...request, parameters: rest })).toThrow(
      conflict,
    );
    expect(
      run(database, { method: "routine.list", parameters: { limit: 10 } }),
    ).toMatchObject({ items: [] });
  });

  it("rejects a replay of a confirmation that changes only the initial state", () => {
    const request = confirmRequest(
      preview(database, "command_routine_paused_replay", { paused: true }),
    );
    if (request.method !== "routine.create.confirm") throw new Error("shape");
    run(database, request);
    expect(() =>
      run(database, {
        ...request,
        parameters: { ...request.parameters, paused: false },
      }),
    ).toThrow(conflict);
    expect(run(database, request)).toMatchObject({ delivery: "duplicate" });
  });

  it("counts a routine created paused against the Project's limit", () => {
    Array.from({ length: MAX_LIVE_ROUTINES_PER_PROJECT }, (_, index) =>
      run(
        database,
        confirmRequest(
          preview(database, `command_routine_paused_cap_${String(index)}`, {
            paused: true,
          }),
        ),
      ),
    );
    expect(() =>
      preview(database, "command_routine_paused_cap_over", { paused: true }),
    ).toThrow(expect.objectContaining({ code: "routine_limit_reached" }));
  });

  it("fails to create without a confirmation that matches a preview", () => {
    const previewed = preview(database, "command_routine_no_confirm");
    const request = confirmRequest(previewed);
    if (request.method !== "routine.create.confirm") throw new Error("shape");
    expect(() =>
      run(database, {
        ...request,
        parameters: { ...request.parameters, proof: "A".repeat(43) },
      }),
    ).toThrow(conflict);
    expect(() =>
      run(database, {
        ...request,
        parameters: {
          ...request.parameters,
          template: { ...template, prompt: "A different instruction." },
        },
      }),
    ).toThrow(conflict);
    expect(
      run(database, { method: "routine.list", parameters: { limit: 10 } }),
    ).toMatchObject({ items: [] });
  });

  it("refuses a schedule below the minimum interval and an unparseable one", () => {
    expect(() =>
      preview(database, "command_routine_fast", {
        schedule: { expression: "*/5 * * * *", timezone: "UTC" },
      }),
    ).toThrow(expect.objectContaining({ code: "routine_interval_too_short" }));
    expect(() =>
      preview(database, "command_routine_bad", {
        schedule: { expression: "61 * * * *", timezone: "UTC" },
      }),
    ).toThrow(expect.objectContaining({ code: "routine_schedule_invalid" }));
  });

  it("fails closed for a Project or Connection that does not exist", () => {
    const missing = expect.objectContaining({ code: "resource_not_found" });
    expect(() =>
      preview(database, "command_routine_no_project", {
        template: { ...template, projectId: "project_missing" },
      }),
    ).toThrow(missing);
    expect(() =>
      preview(database, "command_routine_no_connection", {
        template: { ...template, connectionId: "connection_missing" },
      }),
    ).toThrow(missing);
  });

  it("replays an exact confirmation and reuses its receipt", () => {
    const request = confirmRequest(preview(database, "command_routine_replay"));
    const first = run(database, request);
    const second = run(database, request);
    expect(first).toMatchObject({ delivery: "new" });
    expect(second).toMatchObject({ delivery: "duplicate" });
    expect(
      run(database, { method: "routine.list", parameters: { limit: 10 } }),
    ).toMatchObject({
      items: [{ id: (first as { routine: { id: string } }).routine.id }],
    });
  });

  it("refuses an expired preview", () => {
    const previewed = preview(database, "command_routine_expired");
    expect(() =>
      run(database, confirmRequest(previewed), "2026-10-01T10:00:00.000Z"),
    ).toThrow(conflict);
  });

  it("caps live routines per Project and frees a slot on disable", () => {
    const created = Array.from(
      { length: MAX_LIVE_ROUTINES_PER_PROJECT },
      (_, index) => create(database, `command_routine_cap_${String(index)}`),
    );
    expect(() => preview(database, "command_routine_over_cap")).toThrow(
      expect.objectContaining({ code: "routine_limit_reached" }),
    );
    const first = created[0]?.routine;
    if (first === undefined) throw new Error("routine");
    disable(database, {
      commandId: "command_routine_cap_disable",
      expectedRevision: first.revision,
      routineId: first.id,
    });
    expect(() => create(database, "command_routine_after_cap")).not.toThrow();
  });

  it("limits the cap to its own Project", () => {
    seedSessionTestProject(database, "project_02");
    expect(() =>
      preview(database, "command_routine_other_project", {
        template: { ...template, projectId: "project_02" },
      }),
    ).not.toThrow();
  });

  it("pauses, resumes and disables at the revision the caller read", () => {
    const { routine } = create(database, "command_routine_lifecycle");
    const paused = transition(database, "routine.pause", {
      commandId: "command_routine_pause",
      expectedRevision: routine.revision,
      routineId: routine.id,
    });
    expect(paused.routine).toMatchObject({ revision: "2", state: "paused" });
    expect(paused.routine.nextFireAt).toBeUndefined();
    const resumed = transition(database, "routine.resume", {
      commandId: "command_routine_resume",
      expectedRevision: "2",
      routineId: routine.id,
    });
    expect(resumed.routine).toMatchObject({ revision: "3", state: "active" });
    expect(resumed.routine.nextFireAt).toBeDefined();
    const disabled = disable(database, {
      commandId: "command_routine_disable",
      expectedRevision: "3",
      routineId: routine.id,
    });
    expect(disabled.routine).toMatchObject({
      revision: "4",
      state: "disabled",
    });
    expect(() =>
      transition(database, "routine.resume", {
        commandId: "command_routine_resume_disabled",
        expectedRevision: "4",
        routineId: routine.id,
      }),
    ).toThrow(conflict);
  });

  describe("disable", () => {
    it("previews the routine it names and changes nothing", () => {
      const { routine } = create(database, "command_routine_disable_preview");
      const previewed = previewDisable(
        database,
        disabling("command_disable_preview", routine),
      );
      expect(previewed).toMatchObject({
        actorId,
        expectedRevision: routine.revision,
        name: routine.name,
        routineId: routine.id,
      });
      expect(previewed.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(
        run(database, {
          method: "routine.show",
          parameters: { routineId: routine.id },
        }),
      ).toMatchObject({ routine: { revision: "1", state: "active" } });
    });

    it("refuses a confirmation without a preview, with a forged proof, or for another command", () => {
      const { routine } = create(database, "command_routine_disable_forged");
      const input = disabling("command_disable_forged", routine);
      const previewed = previewDisable(database, input);
      const request = disableRequest(previewed);
      expect(() =>
        run(database, {
          ...request,
          parameters: { ...request.parameters, proof: "A".repeat(43) },
        }),
      ).toThrow(conflict);
      expect(() =>
        run(database, {
          ...request,
          parameters: { ...request.parameters, commandId: "command_other" },
        }),
      ).toThrow(conflict);
      expect(() =>
        run(database, {
          ...request,
          parameters: {
            ...request.parameters,
            inputDigest: `sha256:${"0".repeat(64)}`,
          },
        }),
      ).toThrow(conflict);
      expect(
        run(database, {
          method: "routine.show",
          parameters: { routineId: routine.id },
        }),
      ).toMatchObject({ routine: { state: "active" } });
    });

    it("refuses a create preview's proof and a proof spent by another disable", () => {
      const first = create(database, "command_routine_disable_a").routine;
      const second = create(database, "command_routine_disable_b").routine;
      const request = disableRequest(
        previewDisable(database, disabling("command_disable_a", first)),
      );
      const foreign = preview(database, "command_routine_disable_foreign");
      expect(() =>
        run(database, {
          ...request,
          parameters: {
            ...request.parameters,
            inputDigest: foreign.inputDigest,
            proof: foreign.proof,
          },
        }),
      ).toThrow(conflict);
      expect(() =>
        run(database, {
          ...request,
          parameters: {
            ...request.parameters,
            routineId: second.id,
          },
        }),
      ).toThrow(conflict);
    });

    it("refuses an expired preview", () => {
      const { routine } = create(database, "command_routine_disable_expired");
      const request = disableRequest(
        previewDisable(database, disabling("command_disable_expired", routine)),
      );
      expect(() => run(database, request, "2026-10-01T10:00:00.000Z")).toThrow(
        conflict,
      );
    });

    it("refuses a preview at a stale revision or of a disabled routine", () => {
      const { routine } = create(database, "command_routine_disable_stale");
      expect(() =>
        previewDisable(database, {
          ...disabling("command_disable_stale", routine),
          expectedRevision: "9",
        }),
      ).toThrow(conflict);
      disable(database, disabling("command_disable_once", routine));
      expect(() =>
        previewDisable(database, {
          ...disabling("command_disable_twice", routine),
          expectedRevision: "2",
        }),
      ).toThrow(conflict);
    });

    it("replays the same confirmation as a duplicate and refuses another proof on its command", () => {
      const { routine } = create(database, "command_routine_disable_replay");
      const request = disableRequest(
        previewDisable(database, disabling("command_disable_replay", routine)),
      );
      expect(run(database, request)).toMatchObject({ delivery: "new" });
      expect(run(database, request)).toMatchObject({ delivery: "duplicate" });
      expect(() =>
        run(database, {
          ...request,
          parameters: { ...request.parameters, proof: "A".repeat(43) },
        }),
      ).toThrow(conflict);
    });
  });

  it("refuses a stale revision and records no receipt", () => {
    const { routine } = create(database, "command_routine_stale");
    expect(() =>
      transition(database, "routine.pause", {
        commandId: "command_routine_stale_pause",
        expectedRevision: "9",
        routineId: routine.id,
      }),
    ).toThrow(conflict);
    expect(
      database
        .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
        .get("command_routine_stale_pause"),
    ).toBeUndefined();
  });

  it("lists by state and Project with a cursor and shows a routine", () => {
    const first = create(database, "command_routine_list_1").routine;
    create(database, "command_routine_list_2");
    transition(database, "routine.pause", {
      commandId: "command_routine_list_pause",
      expectedRevision: first.revision,
      routineId: first.id,
    });
    const page = run(database, {
      method: "routine.list",
      parameters: { limit: 1 },
    });
    if (page.method !== "routine.list") throw new Error("list");
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeDefined();
    expect(
      run(database, {
        method: "routine.list",
        parameters: { limit: 10, state: "paused" },
      }),
    ).toMatchObject({ items: [{ id: first.id }] });
    expect(
      run(database, {
        method: "routine.show",
        parameters: { routineId: first.id },
      }),
    ).toMatchObject({ fires: [], routine: { id: first.id, state: "paused" } });
    expect(() =>
      run(database, {
        method: "routine.show",
        parameters: { routineId: `routine_${"0".repeat(32)}` },
      }),
    ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
  });

  it("shows why a fired turn failed and still reads a cause the protocol cannot carry", () => {
    const { routine } = create(database, "command_routine_cause");
    const at = "2026-10-01T09:00:00.000Z";
    const seed = (index: number, failureCode: string) => {
      const sessionId = `session_cause_${String(index)}`;
      const turnId = `turn_cause_${String(index)}`;
      database.exec("PRAGMA foreign_keys = OFF");
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
             profile, state, revision, created_at, updated_at)
           VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
        )
        .run(sessionId, at, at);
      database
        .prepare(
          `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
             failure_reason, failure_code, failure_message, revision,
             session_revision, created_at, updated_at)
           VALUES (?, ?, ?, 'failed', 'Go.', 'runtime_failed', ?, 'The executor exited.',
             1, 1, ?, ?)`,
        )
        .run(turnId, sessionId, `command_${turnId}`, failureCode, at, at);
      database
        .prepare(
          `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
             session_id, turn_id, recorded_at, updated_at)
           VALUES (?, ?, ?, 'started', ?, ?, ?, ?)`,
        )
        .run(
          `fire_${String(index).repeat(32)}`,
          routine.id,
          `2026-10-01T09:0${String(index)}:00.000Z`,
          sessionId,
          turnId,
          at,
          at,
        );
      database.exec("PRAGMA foreign_keys = ON");
    };
    seed(1, "runtime_failed");
    seed(2, "0_not_a_protocol_code");
    const shown = run(database, {
      method: "routine.show",
      parameters: { routineId: routine.id },
    });
    if (shown.method !== "routine.show") throw new Error("show");
    expect(shown.fires).toMatchObject([
      { failureReason: "runtime_failed", turnState: "failed" },
      {
        failure: { code: "runtime_failed", message: "The executor exited." },
        failureReason: "runtime_failed",
        turnState: "failed",
      },
    ]);
    expect(shown.fires[0]).not.toHaveProperty("failure");
  });
});
