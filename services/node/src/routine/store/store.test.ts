import type { DatabaseSync } from "node:sqlite";

import { MAX_LIVE_ROUTINES_PER_PROJECT, type Routine } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { appendAgentRevision, readAgent } from "../../agents/index.js";
import { listObservationRecords } from "../../events/index.js";
import { storeConnection } from "../../storage/transaction/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
} from "../../testing/database/index.js";
import {
  disableTestAgent,
  seedTestAgent,
  seedTestAgentSession,
} from "../../testing/seeds/index.js";
import type { RoutineRequest } from "../base/index.js";
import {
  claimDueFires,
  finishedFireSessions,
  judgeClaimedFire,
  settleFire,
} from "../base/index.js";
import { digestOf } from "../base/index.js";
import {
  actorId,
  claimFirst,
  completeTurn,
  confirmRequest,
  conflict,
  count,
  create,
  firesRecorded,
  nextFireAt,
  preview,
  run,
  schedule,
  seedTurn,
  template,
  tick,
  transition,
  type TransitionInput,
} from "../testing/store-fixture.js";

import { createBinding } from "./preview.js";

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
const runReceipts = (database: DatabaseSync) =>
  count(
    database,
    "SELECT COUNT(*) AS value FROM command_receipts WHERE method = 'routine.run.confirm'",
  );
/** An active hold on `connection_1`. */
const placeConnectionHold = (database: DatabaseSync, at: string): void => {
  database.exec(
    `INSERT INTO holds(hold_id, reason, running, state, revision, created_at, updated_at)
       VALUES ('hold_${"b".repeat(32)}', 'Freeze', 'keep', 'active', 1, '${at}', '${at}');
     INSERT INTO hold_targets(hold_id, target_kind, target_id, position)
       VALUES ('hold_${"b".repeat(32)}', 'connection', 'connection_1', 0);`,
  );
};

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
/** One text for a missing Agent and one of another Project, so a refusal never tells them apart. */
const agentNotFound = (id: string) => `The routine Agent ${id} was not found.`;

const expectRefused = (
  action: () => unknown,
  code: string,
  retryable = false,
) => {
  expect(action).toThrow(expect.objectContaining({ code, retryable }));
};

/** A running Session of a fire, inserted the way a launch leaves it; the Session application holds the foreign keys. */
const seedFireSession = (database: DatabaseSync, sessionId: string): void => {
  const at = tick();
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, at, at);
  database.exec("PRAGMA foreign_keys = ON");
};

/** A restart cut `turnId` and a resume of it, sent by `sender`, runs in the same Session. */
const seedResume = (
  database: DatabaseSync,
  input: {
    readonly sender: string;
    readonly sessionId: string;
    readonly turnId: string;
  },
): void => {
  const { sender, sessionId, turnId } = input;
  const at = tick();
  const commandId = `auto-resume.${turnId}`;
  database
    .prepare(
      `UPDATE session_turns SET state = 'outcome-unknown', response_text = NULL,
         failure_reason = 'runtime_exited' WHERE turn_id = ?`,
    )
    .run(turnId);
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, 'running', 'Resume.', ?, 1, 1, ?, ?)`,
    )
    .run(
      `resume_${turnId}`,
      sessionId,
      commandId,
      `runtime_resume_${turnId}`,
      at,
      at,
    );
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
         result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, ?, 'turn.send', 'sha256:test', '{}', 1, ?, ?, 'session', ?)`,
    )
    .run(commandId, `receipt_${commandId}`, at, sender, sessionId);
  database.exec("PRAGMA foreign_keys = ON");
};

/** A started fire whose first turn a restart cut, with a resume of it from `sender` running. */
const startedThenResumed = (database: DatabaseSync, sender: string) => {
  const { routine } = create(database, "command_routine_resumed");
  const fire = claimFirst(database, routine.nextFireAt);
  seedFireSession(database, "session_cut");
  seedTurn(database, {
    sessionId: "session_cut",
    state: "running",
    turnId: "turn_cut",
  });
  settleFire(storeConnection(database), {
    fireId: fire.fireId,
    now: tick(),
    settlement: {
      outcome: "started",
      sessionId: "session_cut",
      turnId: "turn_cut",
    },
  });
  seedResume(database, {
    sender,
    sessionId: "session_cut",
    turnId: "turn_cut",
  });
  return { fire, routine };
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
        schedule: { expression: "*/4 * * * *", timezone: "UTC" },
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
    expect(
      preview(database, "command_routine_vendor_model", {
        template: { ...base, connectionId: "connection_1", model: "o3" },
      }).template.model,
    ).toBe("o3");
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

  describe("a fire whose turn a restart cut", () => {
    it("stays running while the Node's resume of that turn runs, and offers its Session to stop once the resume ends", () => {
      const { fire, routine } = startedThenResumed(database, "node");
      expect(
        claimDueFires(database, String(nextFireAt(database)), 32).claimed,
      ).toEqual([]);
      expect(settledFires(database)).toEqual([
        { outcome: "started", reason: "", routineId: routine.id },
        { outcome: "skipped", reason: "overlap", routineId: routine.id },
      ]);
      expect(finishedFireSessions(storeConnection(database), 32)).toEqual([]);
      completeTurn(database, "resume_turn_cut");
      expect(finishedFireSessions(storeConnection(database), 32)).toMatchObject(
        [{ fireId: fire.fireId, sessionId: "session_cut" }],
      );
      expect(claimFirst(database, nextFireAt(database))).toMatchObject({
        routineId: routine.id,
      });
    });

    it("never counts a turn anyone else sent under a resume's command ID as the fire's", () => {
      const { routine } = startedThenResumed(database, actorId);
      expect(claimFirst(database, nextFireAt(database))).toMatchObject({
        routineId: routine.id,
      });
      expect(finishedFireSessions(storeConnection(database), 32)).toEqual([]);
    });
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
      settleFire(storeConnection(database), {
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

    it("claims nothing of an archived Project's routine, refuses a run, and claims the waiting work after a restore", () => {
      const { routine } = create(database, "command_routine_archived");
      runRoutine(database, routine, "command_routine_archived_run");
      const archive = (archivedAt = "") =>
        database
          .prepare(
            "UPDATE projects SET archived_at = NULLIF(?, '') WHERE project_id = 'project_01'",
          )
          .run(archivedAt);
      const unclaimed = () =>
        count(
          database,
          "SELECT COUNT(*) AS value FROM routine_fires WHERE trigger_kind = 'manual' AND claimed_at IS NULL",
        );
      archive(tick());
      const none = { claimed: [], failed: [] };
      expect(claimDueFires(database, tick(), 32)).toEqual(none);
      expect(claimDueFires(database, "2026-10-01T10:20:00.000Z", 32)).toEqual(
        none,
      );
      expect(nextFireAt(database)).toBe(routine.nextFireAt);
      expect(firesRecorded(database)).toBe(1);
      expect(unclaimed()).toBe(1);
      expect(() =>
        runRoutine(database, routine, "command_routine_archived_run_2"),
      ).toThrow(
        expect.objectContaining({
          code: "storage_conflict",
          message: expect.stringContaining("The Project is archived"),
        }),
      );
      archive();
      const claims = claimDueFires(database, "2026-10-01T10:20:30.000Z", 32);
      expect(claims.claimed).toHaveLength(1);
      expect(unclaimed()).toBe(0);
      expect(nextFireAt(database)).toBe("2026-10-01T10:30:00.000Z");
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

  describe("Agent", () => {
    const agentId = `agent_${"c".repeat(32)}`;
    const otherAgentId = `agent_${"d".repeat(32)}`;
    const freeAgentId = `agent_${"e".repeat(32)}`;
    const viaAgent = (id = agentId) => ({
      template: { agentId: id, projectId: "project_01", prompt: "Go." },
    });
    /** Agents of `project_01`: `agentId` has no Connection, `otherAgentId` runs through `connection_1`. */
    beforeEach(() => {
      insertConnection(database, tick());
      seedTestAgent(database, { agentId, projectId: "project_01" });
      seedTestAgent(database, {
        agentId: otherAgentId,
        connectionId: "connection_1",
        projectId: "project_01",
      });
    });

    it("creates a routine that runs an Agent and stores no other route", () => {
      const { routine } = create(database, "command_routine_agent", viaAgent());
      expect(routine.template).toEqual(viaAgent().template);
      expect(
        database
          .prepare(
            `SELECT agent_id AS agentId FROM routines
             WHERE connection_id IS NULL AND executor IS NULL AND model IS NULL`,
          )
          .all(),
      ).toEqual([{ agentId }]);
      expect(
        run(database, {
          method: "routine.show",
          parameters: { routineId: routine.id },
        }),
      ).toMatchObject({ routine });
      expect(
        claimDueFires(database, String(routine.nextFireAt), 32).claimed,
      ).toEqual([
        {
          fireId: expect.any(String),
          routineId: routine.id,
          scheduledAt: routine.nextFireAt,
          template: viaAgent().template,
        },
      ]);
    });

    it("binds the Agent to the confirmation", () => {
      const request = confirmRequest(
        preview(database, "command_routine_agent_bound", viaAgent()),
      );
      if (request.method !== "routine.create.confirm") throw new Error("shape");
      expect(() =>
        run(database, {
          ...request,
          parameters: {
            ...request.parameters,
            template: viaAgent(otherAgentId).template,
          },
        }),
      ).toThrow(conflict);
      expect(
        run(database, { method: "routine.list", parameters: { limit: 10 } }),
      ).toMatchObject({ items: [] });
    });

    it("fails closed for an Agent that is missing, of another Project or disabled", () => {
      seedSessionTestProject(database, "project_02");
      const foreignAgentId = `agent_${"f".repeat(32)}`;
      seedTestAgent(database, {
        agentId: foreignAgentId,
        projectId: "project_02",
      });
      const absent = `agent_${"0".repeat(32)}`;
      expect(() =>
        preview(database, "command_agent_missing", viaAgent(absent)),
      ).toThrow(
        expect.objectContaining({
          code: "resource_not_found",
          message: agentNotFound(absent),
        }),
      );
      expect(() =>
        preview(database, "command_agent_foreign", viaAgent(foreignAgentId)),
      ).toThrow(
        expect.objectContaining({
          code: "resource_not_found",
          message: agentNotFound(foreignAgentId),
        }),
      );
      const previewed = preview(
        database,
        "command_agent_disabled_later",
        viaAgent(),
      );
      disableTestAgent(database, agentId, tick());
      expectRefused(
        () => preview(database, "command_agent_disabled", viaAgent()),
        "agent_disabled",
      );
      expectRefused(
        () => run(database, confirmRequest(previewed)),
        "agent_disabled",
      );
      expect(
        run(database, { method: "routine.list", parameters: { limit: 10 } }),
      ).toMatchObject({ items: [] });
    });

    it("refuses an Agent whose harness cannot start a Session yet", () => {
      const piAgentId = `agent_${"9".repeat(32)}`;
      seedTestAgent(database, {
        agentId: piAgentId,
        harness: "pi",
        projectId: "project_01",
      });
      expectRefused(
        () => preview(database, "command_agent_pi", viaAgent(piAgentId)),
        "configuration_invalid",
      );
    });

    it("fails a cron fire for a disabled Agent or a hold on the Agent's Connection, and launches the rest", () => {
      seedTestAgent(database, {
        agentId: freeAgentId,
        projectId: "project_01",
      });
      const disabled = create(database, "command_agent_cron_off", viaAgent());
      const held = create(
        database,
        "command_agent_cron_held",
        viaAgent(otherAgentId),
      );
      const free = create(
        database,
        "command_agent_cron_free",
        viaAgent(freeAgentId),
      );
      disableTestAgent(database, agentId, tick());
      placeConnectionHold(database, tick());
      const claims = claimDueFires(
        database,
        String(disabled.routine.nextFireAt),
        32,
      );
      expect(claims.claimed.map((fire) => fire.routineId)).toEqual([
        free.routine.id,
      ]);
      expect(settledFires(database)).toEqual([
        {
          outcome: "failed",
          reason: "agent_disabled",
          routineId: disabled.routine.id,
        },
        { outcome: "failed", reason: "held", routineId: held.routine.id },
        { outcome: "launching", reason: "", routineId: free.routine.id },
      ]);
    });

    it("refuses a manual run for a disabled Agent or a hold on the Agent's Connection and records nothing", () => {
      const off = create(database, "command_agent_run_off", viaAgent()).routine;
      const held = create(
        database,
        "command_agent_run_held",
        viaAgent(otherAgentId),
      ).routine;
      const offPreview = previewRun(
        database,
        disabling("command_run_off", off),
      );
      disableTestAgent(database, agentId, tick());
      placeConnectionHold(database, tick());
      expectRefused(() => confirmRun(database, offPreview), "agent_disabled");
      expectRefused(
        () => previewRun(database, disabling("command_run_off_2", off)),
        "agent_disabled",
      );
      expectRefused(
        () => previewRun(database, disabling("command_run_held", held)),
        "held",
      );
      expect([firesRecorded(database), runReceipts(database)]).toEqual([0, 0]);
    });

    it("judges a manual fire again at its claim, so an Agent disabled since the run fails it", () => {
      const { routine } = create(database, "command_agent_claim", viaAgent());
      runRoutine(database, routine, "command_run_claim");
      disableTestAgent(database, agentId, tick());
      expect(claimDueFires(database, tick(), 32)).toEqual({
        claimed: [],
        failed: [],
      });
      expect(settledFires(database)).toEqual([
        { outcome: "failed", reason: "agent_disabled", routineId: routine.id },
      ]);
    });

    describe("continue", () => {
      const standingId = `agent_${"1".repeat(32)}`;
      const homeSessionId = "session_home";
      const viaHome = (id = standingId) =>
        ({
          template: {
            agentId: id,
            mode: "continue",
            projectId: "project_01",
            prompt: "Go.",
          },
        }) as const;
      const archiveHome = () =>
        database
          .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
          .run(tick(), homeSessionId);
      /** `standingId` has a live home Session. */
      beforeEach(() => {
        seedTestAgent(database, {
          agentId: standingId,
          homeSessionId,
          projectId: "project_01",
        });
        seedTestAgentSession(database, {
          agentId: standingId,
          sessionId: homeSessionId,
        });
      });

      it("creates a routine that continues the Agent's home Session and claims each fire with that Session", () => {
        const { routine } = create(
          database,
          "command_continue_create",
          viaHome(),
        );
        expect(routine.template).toEqual(viaHome().template);
        expect(
          run(database, {
            method: "routine.show",
            parameters: { routineId: routine.id },
          }),
        ).toMatchObject({ routine });
        expect(
          database
            .prepare("SELECT mode FROM routines WHERE routine_id = ?")
            .all(routine.id),
        ).toEqual([{ mode: "continue" }]);
        expect(
          claimDueFires(database, String(routine.nextFireAt), 32).claimed,
        ).toEqual([
          {
            fireId: expect.any(String),
            homeSessionId,
            routineId: routine.id,
            scheduledAt: routine.nextFireAt,
            template: viaHome().template,
          },
        ]);
      });

      it("refuses to launch a claimed continue fire while the Project is archived", () => {
        const { routine } = create(
          database,
          "command_continue_archived",
          viaHome(),
        );
        const fire = claimDueFires(database, String(routine.nextFireAt), 32)
          .claimed[0];
        if (fire === undefined) throw new Error("Expected a continue fire.");
        expect(judgeClaimedFire(database, fire)).toEqual({ homeSessionId });
        database
          .prepare(
            "UPDATE projects SET archived_at = ? WHERE project_id = 'project_01'",
          )
          .run(tick());
        expect(() => judgeClaimedFire(database, fire)).toThrow(
          expect.objectContaining({
            code: "storage_conflict",
            message: expect.stringContaining("The Project is archived"),
          }),
        );
      });

      it("binds the mode to the confirmation and keeps the digest of a template that names none", () => {
        const request = confirmRequest(
          preview(database, "command_continue_bound", viaHome()),
        );
        if (request.method !== "routine.create.confirm")
          throw new Error("shape");
        expect(() =>
          run(database, {
            ...request,
            parameters: {
              ...request.parameters,
              template: {
                agentId: standingId,
                projectId: "project_01",
                prompt: "Go.",
              },
            },
          }),
        ).toThrow(conflict);
        expect(
          run(database, { method: "routine.list", parameters: { limit: 10 } }),
        ).toMatchObject({ items: [] });
        const parameters = {
          commandId: "command_digest",
          name: "Morning digest",
          schedule,
        };
        const continuing = digestOf(
          createBinding(
            { actorId, database, now: "" },
            { ...parameters, template: viaHome().template },
            "routine_digest",
          ),
        );
        const unnamed = digestOf(
          createBinding(
            { actorId, database, now: "" },
            { ...parameters, template: viaAgent(standingId).template },
            "routine_digest",
          ),
        );
        expect(unnamed).toBe(
          digestOf({
            actorId,
            commandId: "command_digest",
            method: "routine.create.confirm",
            name: "Morning digest",
            paused: false,
            routineId: "routine_digest",
            schedule,
            template: viaAgent(standingId).template,
          }),
        );
        expect(continuing).not.toBe(unnamed);
      });

      it("fails closed for a home Session that is missing, archived, failed or another Agent's", () => {
        const homelessId = `agent_${"2".repeat(32)}`;
        const archivedId = `agent_${"3".repeat(32)}`;
        const failedId = `agent_${"4".repeat(32)}`;
        const borrowerId = `agent_${"5".repeat(32)}`;
        const projectId = "project_01";
        seedTestAgent(database, { agentId: homelessId, projectId });
        seedTestAgent(database, {
          agentId: archivedId,
          homeSessionId: "session_archived",
          projectId,
        });
        seedTestAgentSession(database, {
          agentId: archivedId,
          archivedAt: tick(),
          sessionId: "session_archived",
        });
        seedTestAgent(database, {
          agentId: failedId,
          homeSessionId: "session_failed",
          projectId,
        });
        seedTestAgentSession(database, {
          agentId: failedId,
          sessionId: "session_failed",
          state: "failed",
        });
        seedTestAgent(database, {
          agentId: borrowerId,
          homeSessionId,
          projectId,
        });
        [homelessId, archivedId, failedId, borrowerId].forEach((id) => {
          expectRefused(
            () => preview(database, `command_home_${id}`, viaHome(id)),
            "home_session_unavailable",
          );
        });
        expect(() =>
          preview(database, "command_home_new", viaAgent(homelessId)),
        ).not.toThrow();
        expect(
          run(database, { method: "routine.list", parameters: { limit: 10 } }),
        ).toMatchObject({ items: [] });
      });

      it("fails a cron fire and refuses a manual run once the home Session is archived, and records nothing for the run", () => {
        const cron = create(
          database,
          "command_continue_cron",
          viaHome(),
        ).routine;
        const manual = create(
          database,
          "command_continue_manual",
          viaHome(),
        ).routine;
        const planned = previewRun(
          database,
          disabling("command_continue_run_1", manual),
        );
        archiveHome();
        expectRefused(
          () => confirmRun(database, planned),
          "home_session_unavailable",
        );
        expectRefused(
          () =>
            previewRun(database, disabling("command_continue_run_2", manual)),
          "home_session_unavailable",
        );
        expect([firesRecorded(database), runReceipts(database)]).toEqual([
          0, 0,
        ]);
        expect(
          claimDueFires(database, String(cron.nextFireAt), 32).claimed,
        ).toEqual([]);
        expect(settledFires(database)).toEqual([
          {
            outcome: "failed",
            reason: "home_session_unavailable",
            routineId: cron.id,
          },
          {
            outcome: "failed",
            reason: "home_session_unavailable",
            routineId: manual.id,
          },
        ]);
      });

      it("judges a manual fire again at its claim, so a home Session archived since the run fails it", () => {
        const { routine } = create(
          database,
          "command_continue_claim",
          viaHome(),
        );
        runRoutine(database, routine, "command_run_continue_claim");
        archiveHome();
        expect(claimDueFires(database, tick(), 32)).toEqual({
          claimed: [],
          failed: [],
        });
        expect(settledFires(database)).toEqual([
          {
            outcome: "failed",
            reason: "home_session_unavailable",
            routineId: routine.id,
          },
        ]);
      });

      it("judges a claimed fire again at launch, so an Agent that points elsewhere or is disabled since the claim fails it", () => {
        const { routine } = create(
          database,
          "command_continue_rejudge",
          viaHome(),
        );
        const fire = claimFirst(database, routine.nextFireAt);
        expect(judgeClaimedFire(database, fire)).toEqual({ homeSessionId });
        seedTestAgentSession(database, {
          agentId: standingId,
          sessionId: "session_next",
        });
        const current = readAgent(database, standingId);
        appendAgentRevision(database, {
          ...current,
          revision: "2",
          spec: { ...current.spec, homeSessionId: "session_next" },
          updatedAt: tick(),
        });
        expect(judgeClaimedFire(database, fire)).toEqual({
          blocker: "home_session_unavailable",
        });
        disableTestAgent(database, standingId, tick());
        expect(judgeClaimedFire(database, fire)).toEqual({
          blocker: "agent_disabled",
        });
      });

      it("skips a fire while the previous fire's turn in the home Session is unsettled, and launches once it settles", () => {
        const { routine } = create(
          database,
          "command_continue_overlap",
          viaHome(),
        );
        const fire = claimFirst(database, routine.nextFireAt);
        seedTurn(database, {
          sessionId: homeSessionId,
          state: "running",
          turnId: "turn_overlap",
        });
        settleFire(storeConnection(database), {
          fireId: fire.fireId,
          now: tick(),
          settlement: {
            outcome: "started",
            sessionId: homeSessionId,
            turnId: "turn_overlap",
          },
        });
        expect(
          claimDueFires(database, String(nextFireAt(database)), 32).claimed,
        ).toEqual([]);
        expect(settledFires(database)).toEqual([
          { outcome: "started", reason: "", routineId: routine.id },
          { outcome: "skipped", reason: "overlap", routineId: routine.id },
        ]);
        completeTurn(database, "turn_overlap");
        expect(claimFirst(database, nextFireAt(database))).toMatchObject({
          homeSessionId,
          routineId: routine.id,
        });
      });

      it("starts a fire while a person's turn runs in the home Session, and launches the next fire once its own turn settles", () => {
        const { routine } = create(
          database,
          "command_continue_person",
          viaHome(),
        );
        seedTurn(database, {
          sessionId: homeSessionId,
          state: "running",
          turnId: "turn_person",
        });
        const fire = claimFirst(database, routine.nextFireAt);
        expect(fire).toMatchObject({ homeSessionId, routineId: routine.id });
        seedTurn(database, {
          sessionId: homeSessionId,
          state: "queued",
          turnId: "turn_queued",
        });
        settleFire(storeConnection(database), {
          fireId: fire.fireId,
          now: tick(),
          settlement: {
            outcome: "started",
            sessionId: homeSessionId,
            turnId: "turn_queued",
          },
        });
        completeTurn(database, "turn_queued");
        expect(claimFirst(database, nextFireAt(database))).toMatchObject({
          homeSessionId,
          routineId: routine.id,
        });
      });

      it("never offers a continue routine's home Session to stop, and still offers a new Session's", () => {
        const fresh = create(
          database,
          "command_finished_new",
          viaAgent(),
        ).routine;
        const standing = create(
          database,
          "command_finished_continue",
          viaHome(),
        ).routine;
        const fires = claimDueFires(
          database,
          String(fresh.nextFireAt),
          32,
        ).claimed;
        const fireOf = (routineId: string) => {
          const fire = fires.find((claimed) => claimed.routineId === routineId);
          if (fire === undefined) throw new Error("fire");
          return fire;
        };
        const finish = (fireId: string, sessionId: string, turnId: string) => {
          seedTurn(database, { sessionId, state: "completed", turnId });
          settleFire(storeConnection(database), {
            fireId,
            now: tick(),
            settlement: { outcome: "started", sessionId, turnId },
          });
        };
        seedTestAgentSession(database, { agentId, sessionId: "session_fresh" });
        finish(fireOf(fresh.id).fireId, "session_fresh", "turn_fresh");
        finish(fireOf(standing.id).fireId, homeSessionId, "turn_standing");
        expect(finishedFireSessions(storeConnection(database), 32)).toEqual([
          {
            fireId: fireOf(fresh.id).fireId,
            projectId: "project_01",
            revision: "1",
            routineId: fresh.id,
            sessionId: "session_fresh",
          },
        ]);
      });
    });
  });
});
