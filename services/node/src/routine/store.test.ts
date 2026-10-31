import type { DatabaseSync } from "node:sqlite";

import { MAX_LIVE_ROUTINES_PER_PROJECT, type Routine } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listObservationRecords } from "../events/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
} from "../testing/database.js";

import type { RoutineRequest, RoutineResult } from "./contract.js";
import { claimDueFires, settleFire } from "./fires.js";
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

/** The fields a disable or run confirmation repeats from its preview. */
const confirming = (
  value: Omit<ReturnType<typeof previewDisable>, "method">,
) => ({
  commandId: value.commandId,
  expectedRevision: value.expectedRevision,
  inputDigest: value.inputDigest,
  proof: value.proof,
  routineId: value.routineId,
});

const disableRequest = (
  value: ReturnType<typeof previewDisable>,
): Extract<RoutineRequest, { method: "routine.disable.confirm" }> => ({
  method: "routine.disable.confirm",
  parameters: confirming(value),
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

const previewRun = (
  database: DatabaseSync,
  input: TransitionInput,
  now?: string,
) => {
  const result = run(
    database,
    { method: "routine.run.preview", parameters: input },
    now,
  );
  if (result.method !== "routine.run.preview") throw new Error("preview");
  return result;
};
const confirmRun = (
  database: DatabaseSync,
  value: ReturnType<typeof previewRun>,
  now?: string,
) => {
  const result = run(
    database,
    { method: "routine.run.confirm", parameters: confirming(value) },
    now,
  );
  if (result.method !== "routine.run.confirm") throw new Error("run");
  return result;
};
/** Runs through its preview and confirmation, as the Node requires. */
const runRoutine = (
  database: DatabaseSync,
  routine: Routine,
  commandId: string,
) => confirmRun(database, previewRun(database, disabling(commandId, routine)));
const count = (database: DatabaseSync, sql: string): unknown =>
  database.prepare(sql).get()?.value;
const firesRecorded = (database: DatabaseSync) =>
  count(database, "SELECT COUNT(*) AS value FROM routine_fires");
const runReceipts = (database: DatabaseSync) =>
  count(
    database,
    "SELECT COUNT(*) AS value FROM command_receipts WHERE method = 'routine.run.confirm'",
  );
/** An enabled Connection `connection_1` for project routines to name. */
const insertConnection = (database: DatabaseSync, at: string) =>
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
         config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES ('connection_1', 'one', 'codex-cli', 'system-default', NULL,
         'enabled', 2, 1, ?, ?)`,
    )
    .run(at, at);
/** An active hold on `project_01`. */
const placeHold = (database: DatabaseSync, at: string) => {
  database.exec(
    `INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
       VALUES ('hold_${"a".repeat(32)}', 'Freeze', 'keep', 'active', 1, '${at}', '${at}');
     INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
       VALUES ('hold_${"a".repeat(32)}', 'project', 'project_01', 0);`,
  );
};
const viaConnection = {
  template: {
    connectionId: "connection_1",
    projectId: "project_01",
    prompt: "Go.",
  },
};
const settledFires = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT routine_id AS routineId, outcome, COALESCE(reason, '') AS reason FROM routine_fires ORDER BY sequence",
    )
    .all();

/** A refused run throws its typed code and retryability. */
const expectRefused = (
  action: () => unknown,
  code: string,
  retryable = false,
) => {
  expect(action).toThrow(expect.objectContaining({ code, retryable }));
};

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
      listObservationRecords(database, { afterCursor: "0", limit: 64 }).map(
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

  it("refuses at preview a template its Connection can never serve, naming what to change", () => {
    const at = tick();
    insertConnection(database, at);
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
           config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES ('connection_gateway', 'gateway', 'codex-cli', 'maia-managed',
           '/private/gateway', 'enabled', 2, 1, ?, ?)`,
      )
      .run(at, at);
    database
      .prepare(
        "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES ('connection_gateway', 'https://gateway.example.com', ?)",
      )
      .run(at);
    const base = { projectId: "project_01", prompt: "Go." };
    const refuses = (
      commandId: string,
      refused: Record<string, string>,
      message: string,
    ) => {
      expect(() =>
        preview(database, commandId, { template: { ...base, ...refused } }),
      ).toThrow(
        expect.objectContaining({
          code: "configuration_invalid",
          message: expect.stringContaining(message),
        }),
      );
    };
    refuses(
      "command_routine_no_executor",
      { connectionId: "connection_gateway" },
      "'executor'",
    );
    refuses(
      "command_routine_other_executor",
      { connectionId: "connection_1", executor: "claude-code" },
      "a codex-cli account, not claude-code",
    );
    refuses(
      "command_routine_vendor_model",
      { connectionId: "connection_1", model: "o3" },
      "model",
    );
    expect(
      preview(database, "command_routine_gateway", {
        template: {
          ...base,
          connectionId: "connection_gateway",
          executor: "codex-cli",
          model: "o3",
        },
      }).template.executor,
    ).toBe("codex-cli");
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

  describe("run", () => {
    it("previews a run, then records one launching manual fire for its proof and replays it by command ID", () => {
      const { routine } = create(database, "command_routine_run");
      const input = disabling("command_run_1", routine);
      const previewed = previewRun(database, input);
      expect(previewed).toMatchObject({
        ...input,
        actorId,
        method: "routine.run.preview",
        name: "Morning digest",
      });
      expect([firesRecorded(database), runReceipts(database)]).toEqual([0, 0]);
      const first = confirmRun(database, previewed);
      expect(first).toMatchObject({
        delivery: "new",
        fire: {
          outcome: "launching",
          routineId: routine.id,
          triggerKind: "manual",
        },
        receipt: {
          actorId,
          method: "routine.run.confirm",
          target: { id: first.fire.id, type: "routine_fire" },
        },
      });
      const again = confirmRun(database, previewed);
      expect(again).toMatchObject({
        delivery: "duplicate",
        fire: first.fire,
        receipt: { receiptId: first.receipt.receiptId },
      });
      expect([firesRecorded(database), runReceipts(database)]).toEqual([1, 1]);
      expect(() =>
        confirmRun(database, { ...previewed, expectedRevision: "2" }),
      ).toThrow(conflict);
      const shown = run(database, {
        method: "routine.show",
        parameters: { routineId: routine.id },
      });
      expect(shown).toMatchObject({ fires: [first.fire], routine });
    });

    it("refuses a stale, expired, tampered or other-method proof and records nothing", () => {
      const { routine } = create(database, "command_routine_proof");
      const previewed = previewRun(database, disabling("command_run", routine));
      const disablePreview = previewDisable(
        database,
        disabling("command_run_off", routine),
      );
      [
        { ...previewed, proof: "x".repeat(43) },
        { ...previewed, inputDigest: `sha256:${"0".repeat(64)}` },
        { ...previewed, proof: disablePreview.proof },
        { ...previewed, commandId: "command_run_other" },
      ].forEach((value) => {
        expect(() => confirmRun(database, value)).toThrow(conflict);
      });
      expect(() =>
        run(
          database,
          disableRequest({ ...previewed, method: "routine.disable.preview" }),
        ),
      ).toThrow(conflict);
      expect(() =>
        confirmRun(database, previewed, previewed.expiresAt),
      ).toThrow(conflict);
      expect([firesRecorded(database), runReceipts(database)]).toEqual([0, 0]);
    });

    it("refuses a confirmation after the revision moved since its preview", () => {
      const { routine } = create(database, "command_routine_revision");
      const previewed = previewRun(database, disabling("command_run", routine));
      transition(
        database,
        "routine.pause",
        disabling("command_revision_pause", routine),
      );
      transition(database, "routine.resume", {
        ...disabling("command_revision_resume", routine),
        expectedRevision: "2",
      });
      expect(() => confirmRun(database, previewed)).toThrow(conflict);
      expect(() =>
        previewRun(database, disabling("command_run_stale", routine)),
      ).toThrow(conflict);
      expect([firesRecorded(database), runReceipts(database)]).toEqual([0, 0]);
    });

    it("refuses while the previous fire is unsettled, as a cron fire skips, and keeps the proof for a retry", () => {
      const { routine } = create(database, "command_routine_busy");
      const waiting = previewRun(
        database,
        disabling("command_run_busy_2", routine),
      );
      const first = runRoutine(database, routine, "command_run_busy_1");
      expectRefused(
        () => previewRun(database, disabling("command_run_busy_3", routine)),
        "routine_busy",
        true,
      );
      expectRefused(() => confirmRun(database, waiting), "routine_busy", true);
      expect([firesRecorded(database), runReceipts(database)]).toEqual([1, 1]);
      claimDueFires(database, tick(), 32);
      settleFire(database, {
        fireId: first.fire.id,
        now: tick(),
        settlement: { outcome: "failed", reason: "launch_failed" },
      });
      expect(confirmRun(database, waiting).delivery).toBe("new");
      expect([firesRecorded(database), runReceipts(database)]).toEqual([2, 2]);
    });

    it("refuses a paused, disabled, held, disabled-Connection or unknown routine and records nothing", () => {
      const at = tick();
      insertConnection(database, at);
      const paused = create(database, "command_routine_paused", {
        paused: true,
      }).routine;
      const disabled = create(database, "command_routine_disabled").routine;
      disable(database, disabling("command_routine_disable_run", disabled));
      const connected = create(
        database,
        "command_routine_connection",
        viaConnection,
      ).routine;
      const connectedPreview = previewRun(
        database,
        disabling("command_run_connection", connected),
      );
      database.exec("UPDATE connections SET state = 'disabled', revision = 2");
      expectRefused(
        () => previewRun(database, disabling("command_run_paused", paused)),
        "routine_not_active",
      );
      expectRefused(
        () =>
          previewRun(database, {
            ...disabling("command_run_disabled", disabled),
            expectedRevision: "2",
          }),
        "routine_not_active",
      );
      expectRefused(
        () => confirmRun(database, connectedPreview),
        "connection_disabled",
      );
      expectRefused(
        () =>
          previewRun(database, {
            ...disabling("command_run_unknown", paused),
            routineId: `routine_${"9".repeat(32)}`,
          }),
        "resource_not_found",
      );
      const held = create(database, "command_routine_held").routine;
      const heldPreview = previewRun(
        database,
        disabling("command_run_held", held),
      );
      placeHold(database, at);
      expectRefused(() => confirmRun(database, heldPreview), "held");
      expectRefused(
        () => previewRun(database, disabling("command_run_held_2", held)),
        "held",
      );
      expect([firesRecorded(database), runReceipts(database)]).toEqual([0, 0]);
    });

    it("judges a manual fire again at its claim, so a pause, disable, disabled Connection or hold since the run fails it", () => {
      insertConnection(database, tick());
      const paused = create(database, "command_routine_claim_paused").routine;
      const disabled = create(database, "command_routine_claim_off").routine;
      const connected = create(
        database,
        "command_routine_claim_connection",
        viaConnection,
      ).routine;
      [paused, disabled, connected].forEach((routine) =>
        runRoutine(database, routine, `command_claim_${routine.id}`),
      );
      transition(
        database,
        "routine.pause",
        disabling("command_claim_pause", paused),
      );
      disable(database, disabling("command_claim_disable", disabled));
      database.exec("UPDATE connections SET state = 'disabled', revision = 2");
      expect(claimDueFires(database, tick(), 32)).toEqual({
        claimed: [],
        failed: [],
      });
      const held = create(database, "command_routine_claim_held").routine;
      runRoutine(database, held, "command_claim_held");
      placeHold(database, tick());
      expect(claimDueFires(database, tick(), 32)).toEqual({
        claimed: [],
        failed: [],
      });
      expect(settledFires(database)).toEqual([
        {
          outcome: "failed",
          reason: "routine_not_active",
          routineId: paused.id,
        },
        {
          outcome: "failed",
          reason: "routine_not_active",
          routineId: disabled.id,
        },
        {
          outcome: "failed",
          reason: "connection_disabled",
          routineId: connected.id,
        },
        { outcome: "failed", reason: "held", routineId: held.id },
      ]);
    });

    it("isolates a manual claim that throws, so the tick's other claims still commit", () => {
      const { routine } = create(database, "command_routine_isolated");
      const orphan = `routine_${"e".repeat(32)}`;
      const at = tick();
      database.exec("PRAGMA foreign_keys = OFF");
      database
        .prepare(
          `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
             outcome, recorded_at, updated_at)
           VALUES (?, ?, 'manual', ?, 'launching', ?, ?)`,
        )
        .run(`fire_${"e".repeat(32)}`, orphan, at, at, at);
      database.exec("PRAGMA foreign_keys = ON");
      const claims = claimDueFires(database, String(routine.nextFireAt), 32);
      expect(claims.failed).toEqual([
        { code: "resource_not_found", routineId: orphan },
      ]);
      expect(claims.claimed).toEqual([
        expect.objectContaining({ routineId: routine.id }),
      ]);
    });

    it("lets the next claim launch a manual fire once, judging a due slot at the same instant first", () => {
      const { routine } = create(database, "command_routine_race");
      const slot = "2026-10-01T09:15:00.000Z";
      const ran = confirmRun(
        database,
        previewRun(database, disabling("command_run_race", routine), slot),
        slot,
      );
      expect(ran.fire.scheduledAt).toBe(slot);
      const claims = claimDueFires(database, slot, 32);
      expect(claims.claimed).toEqual([
        {
          fireId: ran.fire.id,
          routineId: routine.id,
          scheduledAt: slot,
          template: routine.template,
        },
      ]);
      expect(claimDueFires(database, slot, 32).claimed).toEqual([]);
      expect(
        database
          .prepare(
            "SELECT trigger_kind AS kind, outcome, COALESCE(reason, '') AS reason FROM routine_fires ORDER BY sequence",
          )
          .all(),
      ).toEqual([
        { kind: "manual", outcome: "launching", reason: "" },
        { kind: "cron", outcome: "skipped", reason: "overlap" },
      ]);
      expect(nextFireAt(database)).toBe("2026-10-01T09:30:00.000Z");
    });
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

  it("shows why a fire's Session failed to start when the fire has no turn", () => {
    const { routine } = create(database, "command_routine_start_cause");
    const at = "2026-10-01T09:00:00.000Z";
    const message =
      "Claude Code did not finish its initialization (exit code 1).";
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES ('session_start_cause', 'workspace_01', 1, 'pi', 'pi-rpc', 'failed', 2, ?, ?)`,
      )
      .run(at, at);
    database
      .prepare(
        `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
           status, working_directory, failure_reason, failure_code, failure_message,
           created_at, updated_at)
         VALUES ('session_start_cause', 'command_start_cause', 'pi', 'pi-rpc', 'failed',
           '/work', 'activation_failed', 'configuration_invalid', ?, ?, ?)`,
      )
      .run(message, at, at);
    database
      .prepare(
        `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome, reason,
           session_id, recorded_at, updated_at)
         VALUES (?, ?, ?, 'failed', 'launch_failed', 'session_start_cause', ?, ?)`,
      )
      .run(`fire_${"7".repeat(32)}`, routine.id, at, at, at);
    database.exec("PRAGMA foreign_keys = ON");
    const shown = run(database, {
      method: "routine.show",
      parameters: { routineId: routine.id },
    });
    if (shown.method !== "routine.show") throw new Error("show");
    expect(shown.fires).toEqual([
      expect.objectContaining({
        failure: { code: "configuration_invalid", message },
        outcome: "failed",
        reason: "launch_failed",
        sessionId: "session_start_cause",
      }),
    ]);
    expect(shown.fires[0]).not.toHaveProperty("failureReason");
  });
});
