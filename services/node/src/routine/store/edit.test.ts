import type { DatabaseSync } from "node:sqlite";

import {
  MAX_LIVE_ROUTINES_PER_PROJECT,
  type Routine,
  ROUTINE_AGGREGATE_TYPE,
  type RoutineSchedule,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { journalHead } from "../../events/index.js";
import { storeConnection } from "../../storage/transaction/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestProject,
  seedSessionTestWorkspace,
} from "../../testing/database/index.js";
import { disableTestAgent, seedTestAgent } from "../../testing/seeds/index.js";
import type { RoutineRequest } from "../base/index.js";
import {
  claimDueFires,
  finishedFireSessions,
  settleFire,
} from "../base/index.js";
import {
  actorId,
  claimFirst,
  completeTurn,
  conflict,
  count,
  create,
  firesRecorded,
  nextFireAt,
  run,
  schedule,
  seedTurn,
  template,
  tick,
  transition,
} from "../testing/store-fixture.js";

import type { MoveConfirmRequest, UpdateConfirmRequest } from "./edit.js";
import { executeRoutineStoreRequest } from "./store.js";

type Fields = {
  readonly agentId?: string;
  readonly prompt?: string;
  readonly schedule?: RoutineSchedule;
};

const hourly = { expression: "0 * * * *", timezone: "UTC" } as const;
const firstHour = "2026-10-01T10:00:00.000Z";
const reviews = "List the pull requests that wait for a review.";
const sibling = "project_02";
const foreign = "project_09";

/** `iso` moved by `milliseconds`, so a test names its instants from the routine's own slot. */
const at = (iso: unknown, milliseconds: number): string =>
  new Date(Date.parse(String(iso)) + milliseconds).toISOString();
const MINUTE = 60_000;

const target = (commandId: string, routine: Routine) => ({
  commandId,
  expectedRevision: routine.revision,
  routineId: routine.id,
});

/** A move's input: the routine at the revision read, and its destination. */
const to = (commandId: string, routine: Routine, projectId = sibling) => ({
  ...target(commandId, routine),
  projectId,
});

const previewUpdate = (
  database: DatabaseSync,
  parameters: ReturnType<typeof target> & Fields,
  now?: string,
) => {
  const result = run(
    database,
    { method: "routine.update.preview", parameters },
    now,
  );
  if (result.method !== "routine.update.preview") throw new Error("preview");
  return result;
};

/** The fields an update confirmation repeats from its preview. */
const updateRequest = (
  value: ReturnType<typeof previewUpdate>,
): UpdateConfirmRequest => {
  const {
    actorId: _actor,
    changes: _changes,
    expiresAt: _expiresAt,
    issuedAt: _issuedAt,
    method: _method,
    name: _name,
    ...parameters
  } = value;
  return { method: "routine.update.confirm", parameters };
};

const confirmUpdate = (
  database: DatabaseSync,
  request: RoutineRequest,
  now?: string,
) => {
  const result = run(database, request, now);
  if (result.method !== "routine.update.confirm") throw new Error("confirm");
  return result;
};

/** Updates through its preview and confirmation, both at `now`. */
const update = (
  database: DatabaseSync,
  parameters: ReturnType<typeof target> & Fields,
  now?: string,
) =>
  confirmUpdate(
    database,
    updateRequest(previewUpdate(database, parameters, now)),
    now,
  );

const previewMove = (
  database: DatabaseSync,
  parameters: ReturnType<typeof target> & { readonly projectId: string },
  now?: string,
) => {
  const result = run(
    database,
    { method: "routine.move.preview", parameters },
    now,
  );
  if (result.method !== "routine.move.preview") throw new Error("preview");
  return result;
};

/** The fields a move confirmation repeats from its preview. */
const moveRequest = (
  value: ReturnType<typeof previewMove>,
): MoveConfirmRequest => {
  const {
    actorId: _actor,
    expiresAt: _expiresAt,
    fromProjectId: _from,
    issuedAt: _issuedAt,
    method: _method,
    moves: _moves,
    name: _name,
    ...parameters
  } = value;
  return { method: "routine.move.confirm", parameters };
};

const confirmMove = (database: DatabaseSync, request: RoutineRequest) => {
  const result = run(database, request);
  if (result.method !== "routine.move.confirm") throw new Error("confirm");
  return result;
};

/** Moves through its preview and confirmation. */
const move = (
  database: DatabaseSync,
  parameters: ReturnType<typeof target> & { readonly projectId: string },
) => confirmMove(database, moveRequest(previewMove(database, parameters)));

/** Everything a refused or previewed change must leave untouched. */
const stored = (database: DatabaseSync) => ({
  events: count(database, "SELECT COUNT(*) AS value FROM domain_events"),
  fires: firesRecorded(database),
  previews: count(database, "SELECT COUNT(*) AS value FROM routine_previews"),
  receipts: count(database, "SELECT COUNT(*) AS value FROM command_receipts"),
  routines: database.prepare("SELECT * FROM routines ORDER BY sequence").all(),
});

const payloads = (database: DatabaseSync, eventType: string) =>
  database
    .prepare(
      "SELECT payload_json AS payload FROM domain_events WHERE event_type = ? ORDER BY global_sequence",
    )
    .all(eventType)
    .map((row): unknown => JSON.parse(String(row.payload)));

const shown = (database: DatabaseSync, routineId: string) => {
  const result = run(database, {
    method: "routine.show",
    parameters: { routineId },
  });
  if (result.method !== "routine.show") throw new Error("show");
  return result.routine;
};

const listed = (database: DatabaseSync, projectId: string) => {
  const result = run(database, {
    method: "routine.list",
    parameters: { limit: 50, projectId },
  });
  if (result.method !== "routine.list") throw new Error("list");
  return result.items;
};

const expectRefused = (
  action: () => unknown,
  code: string,
  retryable = false,
) => {
  expect(action).toThrow(expect.objectContaining({ code, retryable }));
};

/** A routine with a precheck, created through its preview and confirmation. */
const createChecked = (database: DatabaseSync, commandId: string): Routine => {
  const parameters = {
    commandId,
    name: "Checked",
    precheck: { command: ["/bin/sh", "check.sh"], timeoutSeconds: 30 },
    schedule,
    template,
  };
  const context = () => ({
    actorId,
    database,
    now: tick(),
    precheckDigest: `sha256:${"d".repeat(64)}`,
  });
  const previewed = executeRoutineStoreRequest(context(), {
    method: "routine.create.preview",
    parameters,
  });
  if (previewed.method !== "routine.create.preview") throw new Error("p");
  const { inputDigest, proof } = previewed;
  const created = executeRoutineStoreRequest(context(), {
    method: "routine.create.confirm",
    parameters: { ...parameters, inputDigest, proof },
  });
  if (created.method !== "routine.create.confirm") throw new Error("c");
  return created.routine;
};

/** Requests a manual run through its preview and confirmation; the fire waits for the scheduler's claim. */
const requestRun = (
  database: DatabaseSync,
  routine: Routine,
  commandId: string,
) => {
  const parameters = target(commandId, routine);
  const previewed = run(database, {
    method: "routine.run.preview",
    parameters,
  });
  if (previewed.method !== "routine.run.preview") throw new Error("preview");
  const { inputDigest, proof } = previewed;
  run(database, {
    method: "routine.run.confirm",
    parameters: { ...parameters, inputDigest, proof },
  });
};

const disable = (
  database: DatabaseSync,
  routine: Routine,
  commandId: string,
) => {
  const parameters = target(commandId, routine);
  const previewed = run(database, {
    method: "routine.disable.preview",
    parameters,
  });
  if (previewed.method !== "routine.disable.preview") throw new Error("p");
  const { inputDigest, proof } = previewed;
  const result = run(database, {
    method: "routine.disable.confirm",
    parameters: { ...parameters, inputDigest, proof },
  });
  if (result.method !== "routine.disable.confirm") throw new Error("c");
  return result.routine;
};

const failFire = (database: DatabaseSync, fireId: string, now = tick()) => {
  settleFire(storeConnection(database), {
    fireId,
    now,
    settlement: { outcome: "failed", reason: "launch_failed" },
  });
};

/** A running Session in `workspace_01`, inserted the way a launch leaves it; the Session application holds the foreign keys. */
const seedFireSession = (database: DatabaseSync, sessionId: string): void => {
  const now = tick();
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, now, now);
  database.exec("PRAGMA foreign_keys = ON");
};

/** A second Project of `project_01`'s container, and one of another container. */
const seedProjects = (database: DatabaseSync): void => {
  seedSessionTestProject(database, foreign);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
       SELECT ?, 'Sibling', 1, created_at, updated_at, container_id
       FROM projects WHERE project_id = 'project_01'`,
    )
    .run(sibling);
};

describe("routine update", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
  });
  afterEach(() => {
    database.close();
  });

  it("previews the before and after of each named field and the next fire, and changes nothing", () => {
    const { routine } = create(database, "command_update_preview");
    const before = stored(database);
    const previewed = previewUpdate(database, {
      ...target("command_update_preview_1", routine),
      prompt: reviews,
      schedule: hourly,
    });
    expect(previewed).toMatchObject({
      actorId,
      expectedRevision: "1",
      name: routine.name,
      routineId: routine.id,
    });
    expect(previewed.changes).toEqual({
      prompt: { after: reviews, before: template.prompt },
      schedule: { after: hourly, before: schedule, nextFireAt: firstHour },
    });
    expect(stored(database)).toEqual({ ...before, previews: 1 });
  });

  it("writes the named fields alone, advances the revision and receipts the fields without the prompt", () => {
    const { routine } = create(database, "command_update_confirm");
    const result = update(database, {
      ...target("command_update_confirm_1", routine),
      prompt: reviews,
      schedule: hourly,
    });
    expect(result).toMatchObject({
      changed: ["prompt", "schedule"],
      delivery: "new",
      receipt: {
        actorId,
        commandId: "command_update_confirm_1",
        method: "routine.update.confirm",
        target: { id: routine.id, type: ROUTINE_AGGREGATE_TYPE },
      },
    });
    expect(result.routine).toEqual({
      ...routine,
      nextFireAt: firstHour,
      revision: "2",
      schedule: hourly,
      template: { ...template, prompt: reviews },
      updatedAt: result.routine.updatedAt,
    });
    expect(JSON.stringify(result.receipt)).not.toContain(reviews);
    expect(shown(database, routine.id)).toEqual(result.routine);
    expect(listed(database, template.projectId)).toEqual([result.routine]);
    expect(payloads(database, "routine.updated")).toEqual([
      { changed: ["prompt", "schedule"], routineId: routine.id },
    ]);
    expect(stored(database).previews).toBe(0);
  });

  it("refuses a field that already holds the named value, and an Agent for a routine that runs none", () => {
    const { routine } = create(database, "command_update_same");
    const before = stored(database);
    const same: readonly Fields[] = [
      { prompt: template.prompt },
      { schedule: { expression: "*/15 * * * *", timezone: "UTC" } },
      { prompt: reviews, schedule },
      { agentId: `agent_${"c".repeat(32)}` },
    ];
    same.forEach((fields, index) => {
      expectRefused(
        () =>
          previewUpdate(database, {
            ...target(`command_update_same_${String(index)}`, routine),
            ...fields,
          }),
        "configuration_invalid",
      );
    });
    expect(stored(database)).toEqual(before);
  });

  describe("Agent", () => {
    const agentId = `agent_${"c".repeat(32)}`;
    const otherAgentId = `agent_${"d".repeat(32)}`;
    const foreignAgentId = `agent_${"e".repeat(32)}`;
    const viaAgent = {
      template: { agentId, projectId: "project_01", prompt: "Go." },
    };
    beforeEach(() => {
      seedSessionTestProject(database, foreign);
      seedTestAgent(database, { agentId, projectId: "project_01" });
      seedTestAgent(database, {
        agentId: otherAgentId,
        projectId: "project_01",
      });
      seedTestAgent(database, { agentId: foreignAgentId, projectId: foreign });
    });

    it("replaces the Agent with another active Agent of the routine's Project", () => {
      const { routine } = create(database, "command_update_agent", viaAgent);
      const result = update(database, {
        ...target("command_update_agent_1", routine),
        agentId: otherAgentId,
      });
      expect(result.changed).toEqual(["agentId"]);
      expect(result.routine.template).toEqual({
        ...viaAgent.template,
        agentId: otherAgentId,
      });
      expect(result.routine.nextFireAt).toBe(routine.nextFireAt);
    });

    it("refuses an Agent of another Project and a disabled Agent, as a create does", () => {
      const { routine } = create(database, "command_update_agents", viaAgent);
      const naming = (commandId: string, id: string) => ({
        ...target(commandId, routine),
        agentId: id,
      });
      expectRefused(
        () =>
          previewUpdate(database, naming("command_agent_far", foreignAgentId)),
        "resource_not_found",
      );
      const request = updateRequest(
        previewUpdate(database, naming("command_agent_off", otherAgentId)),
      );
      disableTestAgent(database, otherAgentId, tick());
      const before = stored(database);
      expectRefused(() => run(database, request), "agent_disabled");
      expect(stored(database)).toEqual(before);
    });
  });

  it("refuses a confirmation after the routine moved to another revision, and writes nothing", () => {
    const { routine } = create(database, "command_update_stale");
    const input = {
      ...target("command_update_stale_1", routine),
      prompt: reviews,
    };
    const request = updateRequest(previewUpdate(database, input));
    transition(database, "routine.pause", target("command_pause", routine));
    const before = stored(database);
    expect(() => run(database, request)).toThrow(conflict);
    expect(() =>
      previewUpdate(database, { ...input, commandId: "command_stale_2" }),
    ).toThrow(conflict);
    expect(stored(database)).toEqual(before);
    expect(shown(database, routine.id).template.prompt).toBe(template.prompt);
  });

  it("returns the first receipt for a retry of the same command and writes nothing twice", () => {
    const { routine } = create(database, "command_update_retry");
    const request = updateRequest(
      previewUpdate(database, {
        ...target("command_update_retry_1", routine),
        prompt: reviews,
      }),
    );
    const first = confirmUpdate(database, request);
    const before = stored(database);
    expect(confirmUpdate(database, request)).toEqual({
      ...first,
      delivery: "duplicate",
    });
    expect(() =>
      run(database, {
        ...request,
        parameters: { ...request.parameters, prompt: "Another instruction." },
      }),
    ).toThrow(conflict);
    expect(stored(database)).toEqual(before);
    expect(payloads(database, "routine.updated")).toHaveLength(1);
  });

  it("binds the confirmation to its actor, command, fields, digest and lifetime", () => {
    const { routine } = create(database, "command_update_bound");
    const request = updateRequest(
      previewUpdate(database, {
        ...target("command_update_bound_1", routine),
        prompt: reviews,
      }),
    );
    const before = stored(database);
    const tampered: readonly Partial<UpdateConfirmRequest["parameters"]>[] = [
      { proof: "A".repeat(43) },
      { commandId: "command_update_other" },
      { prompt: "Another instruction." },
      { schedule: hourly },
      { inputDigest: `sha256:${"0".repeat(64)}` },
    ];
    tampered.forEach((change) => {
      expect(() =>
        run(database, {
          ...request,
          parameters: { ...request.parameters, ...change },
        }),
      ).toThrow(conflict);
    });
    expect(() =>
      executeRoutineStoreRequest(
        { actorId: "actor_other", database, now: tick() },
        request,
      ),
    ).toThrow(conflict);
    expect(() => run(database, request, firstHour)).toThrow(conflict);
    expect(stored(database)).toEqual(before);
    expect(confirmUpdate(database, request).routine.revision).toBe("2");
  });

  it("leaves a fire that already started with the prompt it took, and gives the next fire the new one", () => {
    const { routine } = create(database, "command_update_running");
    const fire = claimFirst(database, routine.nextFireAt);
    seedFireSession(database, "session_running");
    seedTurn(database, {
      sessionId: "session_running",
      state: "running",
      turnId: "turn_running",
    });
    settleFire(storeConnection(database), {
      fireId: fire.fireId,
      now: tick(),
      settlement: {
        outcome: "started",
        sessionId: "session_running",
        turnId: "turn_running",
      },
    });
    const result = update(database, {
      ...target("command_update_running_1", routine),
      prompt: reviews,
    });
    expect(result.routine.template.prompt).toBe(reviews);
    expect(fire.template).toEqual(template);
    completeTurn(database, "turn_running");
    expect(claimFirst(database, nextFireAt(database)).template.prompt).toBe(
      reviews,
    );
  });

  it("waits for a requested run to be claimed, so a queued run keeps what was confirmed for it", () => {
    const { routine } = create(database, "command_update_queued");
    const input = {
      ...target("command_update_queued_1", routine),
      prompt: reviews,
    };
    const request = updateRequest(previewUpdate(database, input));
    requestRun(database, routine, "command_update_queued_run");
    const before = stored(database);
    expectRefused(() => run(database, request), "routine_busy", true);
    expectRefused(
      () =>
        previewUpdate(database, { ...input, commandId: "command_queued_2" }),
      "routine_busy",
      true,
    );
    expect(stored(database)).toEqual(before);
    const [queued] = claimDueFires(database, tick(), 32).claimed;
    expect(queued?.template).toEqual(template);
    expect(confirmUpdate(database, request).routine.template.prompt).toBe(
      reviews,
    );
    failFire(database, queued?.fireId ?? "");
    expect(claimFirst(database, nextFireAt(database)).template.prompt).toBe(
      reviews,
    );
  });

  it("waits for a due slot to be claimed, then arms the new schedule once: no fire lost, none doubled", () => {
    const { routine } = create(database, "command_update_due");
    const due = String(routine.nextFireAt);
    const input = {
      ...target("command_update_due_1", routine),
      schedule: { everyMinutes: 15, startsAt: due },
    };
    expectRefused(
      () => previewUpdate(database, input, at(due, 20_000)),
      "routine_busy",
      true,
    );
    expect(firesRecorded(database)).toBe(0);
    const fire = claimFirst(database, at(due, 21_000));
    expect(fire.scheduledAt).toBe(due);
    failFire(database, fire.fireId, at(due, 22_000));
    const result = update(database, input, at(due, 30_000));
    expect(result.routine.nextFireAt).toBe(at(due, 15 * MINUTE));
    expect(claimDueFires(database, at(due, 40_000), 32).claimed).toEqual([]);
    expect(firesRecorded(database)).toBe(1);
    expect(claimFirst(database, at(due, 15 * MINUTE)).scheduledAt).toBe(
      at(due, 15 * MINUTE),
    );
    expect(
      database
        .prepare(
          "SELECT scheduled_at AS slot FROM routine_fires ORDER BY sequence",
        )
        .all(),
    ).toEqual([{ slot: due }, { slot: at(due, 15 * MINUTE) }]);
  });

  it("replaces a slot that is not yet due with the new schedule's first slot, and fires that one alone", () => {
    const { routine } = create(database, "command_update_rearm");
    const due = String(routine.nextFireAt);
    const result = update(
      database,
      {
        ...target("command_update_rearm_1", routine),
        schedule: { everyMinutes: 20, startsAt: at(due, -15 * MINUTE) },
      },
      at(due, -10_000),
    );
    expect(result.routine.nextFireAt).toBe(at(due, 5 * MINUTE));
    expect(claimDueFires(database, at(due, MINUTE), 32).claimed).toEqual([]);
    expect(claimFirst(database, at(due, 5 * MINUTE)).scheduledAt).toBe(
      at(due, 5 * MINUTE),
    );
    expect(firesRecorded(database)).toBe(1);
    expect(nextFireAt(database)).toBe(at(due, 25 * MINUTE));
  });

  it("updates a paused routine without resuming it and a disabled one without enabling it", () => {
    const { routine } = create(database, "command_update_paused");
    const paused = transition(
      database,
      "routine.pause",
      target("command_update_pause", routine),
    ).routine;
    const input = {
      ...target("command_update_paused_1", paused),
      prompt: reviews,
      schedule: hourly,
    };
    const previewed = previewUpdate(database, input);
    expect(previewed.changes.schedule).toEqual({
      after: hourly,
      before: schedule,
    });
    const changed = confirmUpdate(database, updateRequest(previewed)).routine;
    expect(changed).toMatchObject({ revision: "3", state: "paused" });
    expect(changed.nextFireAt).toBeUndefined();
    expect(nextFireAt(database)).toBeNull();
    expect(
      transition(
        database,
        "routine.resume",
        target("command_update_resume", changed),
      ).routine.nextFireAt,
    ).toBe(firstHour);
    const off = disable(
      database,
      create(database, "command_update_disabled").routine,
      "command_update_disable",
    );
    const kept = update(database, {
      ...target("command_update_disabled_1", off),
      prompt: reviews,
      schedule: hourly,
    }).routine;
    expect(kept).toMatchObject({ revision: "3", state: "disabled" });
    expect(kept.nextFireAt).toBeUndefined();
  });

  it("starts a new event schedule after its own update, and arms a slot again for a time schedule", () => {
    const { routine } = create(database, "command_update_event");
    const event = { event: "routine.updated" } as const;
    const onEvent = update(database, {
      ...target("command_update_event_1", routine),
      schedule: event,
    }).routine;
    expect(onEvent.schedule).toEqual(event);
    expect(onEvent.nextFireAt).toBeUndefined();
    expect(
      database.prepare("SELECT event_cursor AS cursor FROM routines").get(),
    ).toEqual({ cursor: Number(journalHead(database)) });
    expect(claimDueFires(database, firstHour, 32).claimed).toEqual([]);
    expect(firesRecorded(database)).toBe(0);
    const timed = update(
      database,
      { ...target("command_update_event_2", onEvent), schedule: hourly },
      at(firstHour, MINUTE),
    ).routine;
    expect(timed.nextFireAt).toBe(at(firstHour, 60 * MINUTE));
    expect(
      database
        .prepare("SELECT event_cursor IS NULL AS cleared FROM routines")
        .get(),
    ).toEqual({ cleared: 1 });
  });

  it("keeps an event routine's place in the journal when its prompt changes", () => {
    const event = { event: "routine.paused" } as const;
    const { routine } = create(database, "command_update_cursor", {
      schedule: event,
    });
    const other = create(database, "command_update_cursor_other").routine;
    transition(
      database,
      "routine.pause",
      target("command_cursor_pause", other),
    );
    update(database, {
      ...target("command_update_cursor_1", routine),
      prompt: reviews,
    });
    const [fire] = claimDueFires(database, tick(), 32).claimed;
    expect(fire).toMatchObject({
      routineId: routine.id,
      template: { prompt: reviews },
    });
  });

  it("refuses an event schedule for a routine with a precheck, and a schedule a create would refuse", () => {
    const checked = createChecked(database, "command_update_precheck");
    const before = stored(database);
    const naming = (commandId: string, next: RoutineSchedule) => ({
      ...target(commandId, checked),
      schedule: next,
    });
    expectRefused(
      () =>
        previewUpdate(
          database,
          naming("command_precheck_event", { event: "routine.updated" }),
        ),
      "routine_schedule_invalid",
    );
    expectRefused(
      () =>
        previewUpdate(
          database,
          naming("command_precheck_fast", {
            expression: "* * * * *",
            timezone: "UTC",
          }),
        ),
      "routine_interval_too_short",
    );
    expect(stored(database)).toEqual(before);
    expect(
      update(database, naming("command_precheck_hourly", hourly)).routine
        .precheck,
    ).toEqual(checked.precheck);
  });

  it("refuses an update of an unknown routine", () => {
    expectRefused(
      () =>
        previewUpdate(database, {
          commandId: "command_update_unknown",
          expectedRevision: "1",
          prompt: reviews,
          routineId: `routine_${"f".repeat(32)}`,
        }),
      "resource_not_found",
    );
  });
});

describe("routine move", () => {
  let database: DatabaseSync;
  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedProjects(database);
  });
  afterEach(() => {
    database.close();
  });

  it("previews the Project the routine leaves, the one it goes to and what stays attached, and changes nothing", () => {
    const { routine } = create(database, "command_move_preview");
    failFire(database, claimFirst(database, routine.nextFireAt).fireId);
    const before = stored(database);
    const previewed = previewMove(
      database,
      to("command_move_preview_1", routine),
    );
    expect(previewed).toMatchObject({
      actorId,
      expectedRevision: "1",
      fromProjectId: "project_01",
      moves: { fires: 1, triggers: 0 },
      name: routine.name,
      projectId: sibling,
      routineId: routine.id,
    });
    expect(stored(database)).toEqual({ ...before, previews: 1 });
  });

  it("moves the routine, keeps its schedule, state and fires, and receipts the move", () => {
    const { routine } = create(database, "command_move_confirm");
    const fire = claimFirst(database, routine.nextFireAt);
    failFire(database, fire.fireId);
    const armed = nextFireAt(database);
    const result = move(database, to("command_move_confirm_1", routine));
    expect(result).toMatchObject({
      delivery: "new",
      fromProjectId: "project_01",
      receipt: {
        actorId,
        commandId: "command_move_confirm_1",
        method: "routine.move.confirm",
        target: { id: routine.id, type: ROUTINE_AGGREGATE_TYPE },
      },
    });
    expect(result.routine).toEqual({
      ...routine,
      nextFireAt: armed,
      revision: "2",
      template: { ...template, projectId: sibling },
      updatedAt: result.routine.updatedAt,
    });
    expect(listed(database, "project_01")).toEqual([]);
    expect(listed(database, sibling)).toEqual([result.routine]);
    expect(shown(database, routine.id)).toEqual(result.routine);
    expect(payloads(database, "routine.moved")).toEqual([
      {
        fromProjectId: "project_01",
        routineId: routine.id,
        toProjectId: sibling,
      },
    ]);
    expect(
      database
        .prepare("SELECT routine_id AS routineId FROM routine_fires")
        .all(),
    ).toEqual([{ routineId: routine.id }]);
    expect(claimFirst(database, armed).template.projectId).toBe(sibling);
  });

  it("returns the first receipt for a retry of the same move and writes nothing twice", () => {
    const { routine } = create(database, "command_move_retry");
    const request = moveRequest(
      previewMove(database, to("command_move_retry_1", routine)),
    );
    const first = confirmMove(database, request);
    const before = stored(database);
    expect(confirmMove(database, request)).toEqual({
      ...first,
      delivery: "duplicate",
    });
    expect(stored(database)).toEqual(before);
    expect(payloads(database, "routine.moved")).toHaveLength(1);
  });

  it("refuses the same Project, a Project of another container, an unknown Project and an unknown routine", () => {
    const { routine } = create(database, "command_move_refused");
    const before = stored(database);
    const refusals = [
      ["project_01", "configuration_invalid"],
      [foreign, "configuration_invalid"],
      ["project_77", "resource_not_found"],
    ] as const;
    refusals.forEach(([projectId, code], index) => {
      expectRefused(
        () =>
          previewMove(
            database,
            to(`command_move_refused_${String(index)}`, routine, projectId),
          ),
        code,
      );
    });
    expectRefused(
      () =>
        previewMove(database, {
          commandId: "command_move_unknown",
          expectedRevision: "1",
          projectId: sibling,
          routineId: `routine_${"f".repeat(32)}`,
        }),
      "resource_not_found",
    );
    expect(stored(database)).toEqual(before);
  });

  it("refuses a confirmation after the routine or the destination changed, and writes nothing", () => {
    const { routine } = create(database, "command_move_stale");
    const stale = moveRequest(
      previewMove(database, to("command_move_stale_1", routine)),
    );
    const paused = transition(
      database,
      "routine.pause",
      target("command_move_pause", routine),
    ).routine;
    const bound = moveRequest(
      previewMove(database, to("command_move_stale_2", paused)),
    );
    const before = stored(database);
    expect(() => run(database, stale)).toThrow(conflict);
    expect(() =>
      run(database, {
        ...bound,
        parameters: { ...bound.parameters, projectId: foreign },
      }),
    ).toThrow(conflict);
    expect(() =>
      executeRoutineStoreRequest(
        { actorId: "actor_other", database, now: tick() },
        bound,
      ),
    ).toThrow(conflict);
    expect(stored(database)).toEqual(before);
    expect(confirmMove(database, bound).routine).toMatchObject({
      revision: "3",
      state: "paused",
    });
    expect(nextFireAt(database)).toBeNull();
  });

  it("applies the destination's rules: its Agent, its room for routines and no precheck", () => {
    const agentId = `agent_${"c".repeat(32)}`;
    seedTestAgent(database, { agentId, projectId: "project_01" });
    const withAgent = create(database, "command_move_agent", {
      template: { agentId, projectId: "project_01", prompt: "Go." },
    }).routine;
    expectRefused(
      () => previewMove(database, to("command_move_agent_1", withAgent)),
      "resource_not_found",
    );
    const checked = createChecked(database, "command_move_precheck");
    expectRefused(
      () => previewMove(database, to("command_move_precheck_1", checked)),
      "configuration_invalid",
    );
    const { routine } = create(database, "command_move_full");
    const request = moveRequest(
      previewMove(database, to("command_move_full_1", routine)),
    );
    Array.from({ length: MAX_LIVE_ROUTINES_PER_PROJECT }, (_, index) =>
      create(database, `command_move_fill_${String(index)}`, {
        template: { ...template, projectId: sibling },
      }),
    );
    const before = stored(database);
    expectRefused(() => run(database, request), "routine_limit_reached");
    expect(stored(database)).toEqual(before);
    const off = disable(database, routine, "command_move_disable");
    expect(
      move(database, to("command_move_disabled", off)).routine,
    ).toMatchObject({ state: "disabled", template: { projectId: sibling } });
  });

  it("waits for a requested run to be claimed before it moves the routine", () => {
    const { routine } = create(database, "command_move_queued");
    requestRun(database, routine, "command_move_queued_run");
    expectRefused(
      () => previewMove(database, to("command_move_queued_1", routine)),
      "routine_busy",
      true,
    );
    const [queued] = claimDueFires(database, tick(), 32).claimed;
    expect(queued?.template.projectId).toBe("project_01");
    expect(
      move(database, to("command_move_queued_2", routine)).routine.template
        .projectId,
    ).toBe(sibling);
  });

  it("stops a finished fire's Session as its own Project after the routine moved", () => {
    seedSessionTestWorkspace(database, {
      projectId: sibling,
      revision: 1n,
      workspaceId: "workspace_02",
    });
    const { routine } = create(database, "command_move_session");
    const fire = claimFirst(database, routine.nextFireAt);
    seedFireSession(database, "session_moved");
    seedTurn(database, {
      sessionId: "session_moved",
      state: "completed",
      turnId: "turn_moved",
    });
    settleFire(storeConnection(database), {
      fireId: fire.fireId,
      now: tick(),
      settlement: {
        outcome: "started",
        sessionId: "session_moved",
        turnId: "turn_moved",
      },
    });
    move(database, to("command_move_session_1", routine));
    expect(finishedFireSessions(storeConnection(database), 32)).toEqual([
      {
        fireId: fire.fireId,
        projectId: "project_01",
        revision: "1",
        routineId: routine.id,
        sessionId: "session_moved",
      },
    ]);
  });
});
