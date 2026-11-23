import type { DatabaseSync } from "node:sqlite";

import { MAX_ACTIVE_ROUTINE_TRIGGERS } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listObservationRecords } from "../events/index.js";
import { makeSessionTestDatabase } from "../testing/database.js";

import type { RoutineRequest, RoutineResult } from "./contract.js";
import type { RoutineStoreContext } from "./proof.js";
import { executeRoutineStoreRequest } from "./store.js";

const actorId = "actor_local_user";
const signingSecret = "Zq7-signing-secret-never-stored-in-sql";
const filters = [{ equals: "opened", path: "action" }];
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

const createRoutine = (database: DatabaseSync, commandId = "command_r1") => {
  const base = {
    commandId,
    name: "Issue triage",
    schedule: { expression: "*/15 * * * *", timezone: "UTC" },
    template: {
      executor: "claude-code",
      projectId: "project_01",
      prompt: "Triage the issue.",
    },
  } as const;
  const previewed = run(database, {
    method: "routine.create.preview",
    parameters: base,
  });
  if (previewed.method !== "routine.create.preview") throw new Error("preview");
  const created = run(database, {
    method: "routine.create.confirm",
    parameters: {
      ...base,
      inputDigest: previewed.inputDigest,
      proof: previewed.proof,
    },
  });
  if (created.method !== "routine.create.confirm") throw new Error("confirm");
  return created.routine;
};

type Intent = {
  readonly commandId: string;
  readonly filters?: typeof filters;
  readonly ratePerMinute?: number;
  readonly routineId: string;
};

const previewTrigger = (
  database: DatabaseSync,
  intent: Intent,
  now?: string,
) => {
  const result = run(
    database,
    {
      method: "routine.trigger.create.preview",
      parameters: { filters, ratePerMinute: 6, ...intent },
    },
    now,
  );
  if (result.method !== "routine.trigger.create.preview")
    throw new Error("preview");
  return result;
};

const confirmRequest = (
  value: ReturnType<typeof previewTrigger>,
  overrides: Partial<{
    ratePerMinute: number;
    signingSecret: string;
  }> = {},
): Extract<RoutineRequest, { method: "routine.trigger.create.confirm" }> => ({
  method: "routine.trigger.create.confirm",
  parameters: {
    commandId: value.commandId,
    filters: value.filters,
    inputDigest: value.inputDigest,
    proof: value.proof,
    ratePerMinute: overrides.ratePerMinute ?? value.ratePerMinute,
    routineId: value.routineId,
    signingSecret: overrides.signingSecret ?? signingSecret,
  },
});

const createTrigger = (database: DatabaseSync, intent: Intent) => {
  const result = run(
    database,
    confirmRequest(previewTrigger(database, intent)),
  );
  if (result.method !== "routine.trigger.create.confirm")
    throw new Error("confirm");
  return result;
};

const disableTrigger = (
  database: DatabaseSync,
  input: { commandId: string; expectedRevision: string; triggerId: string },
) => run(database, { method: "routine.trigger.disable", parameters: input });

const count = (database: DatabaseSync, sql: string): unknown =>
  database.prepare(sql).get()?.value;
const triggers = (database: DatabaseSync) =>
  count(database, "SELECT COUNT(*) AS value FROM routine_triggers");
const receipts = (database: DatabaseSync) =>
  count(
    database,
    "SELECT COUNT(*) AS value FROM command_receipts WHERE method LIKE 'routine.trigger.%'",
  );

/** Every table's rows as text, so a stored secret cannot hide in any column. */
const everythingStored = (database: DatabaseSync): string =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((table) =>
      JSON.stringify(
        database
          .prepare(`SELECT * FROM "${String(table.name)}"`)
          .all()
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([key, value]) => [
                key,
                typeof value === "bigint" ? value.toString() : value,
              ]),
            ),
          ),
      ),
    )
    .join("\n");

const eventTypes = (database: DatabaseSync): readonly string[] =>
  listObservationRecords(database, { afterCursor: "0", limit: 64 }).map(
    (event) => event.eventType,
  );

const conflict = expect.objectContaining({ code: "storage_conflict" });

describe("routine trigger store", () => {
  let database: DatabaseSync;
  let routineId: string;
  beforeEach(() => {
    database = makeSessionTestDatabase();
    routineId = createRoutine(database).id;
  });
  afterEach(() => {
    database.close();
  });

  it("previews without writing a trigger, a receipt or an event", () => {
    const events = eventTypes(database);
    const previewed = previewTrigger(database, {
      commandId: "command_t1",
      routineId,
    });
    expect(previewed.triggerId).toMatch(/^trigger_[a-f0-9]{32}$/u);
    expect(triggers(database)).toBe(0);
    expect(receipts(database)).toBe(0);
    expect(eventTypes(database)).toEqual(events);
    expect(JSON.stringify(previewed)).not.toContain(signingSecret);
  });

  it("creates an active trigger once and replays the same receipt for the same command", () => {
    const previewed = previewTrigger(database, {
      commandId: "command_t1",
      routineId,
    });
    const first = run(database, confirmRequest(previewed));
    const again = run(database, confirmRequest(previewed));
    if (
      first.method !== "routine.trigger.create.confirm" ||
      again.method !== "routine.trigger.create.confirm"
    )
      throw new Error("confirm");
    expect(first).toMatchObject({
      delivery: "new",
      trigger: {
        confirmedBy: actorId,
        filters,
        id: previewed.triggerId,
        ratePerMinute: 6,
        revision: "1",
        routineId,
        state: "active",
      },
    });
    expect(first.receipt.target).toEqual({
      id: previewed.triggerId,
      type: "routine_trigger",
    });
    expect(again).toMatchObject({ delivery: "duplicate" });
    expect(again.receipt.receiptId).toBe(first.receipt.receiptId);
    expect(triggers(database)).toBe(1);
    expect(receipts(database)).toBe(1);
    expect(
      eventTypes(database).filter((type) => type === "routine.trigger.created"),
    ).toHaveLength(1);
  });

  it("never lets the signing secret reach a result, a receipt, an event or any table", () => {
    const previewed = previewTrigger(database, {
      commandId: "command_t1",
      routineId,
    });
    const created = run(database, confirmRequest(previewed));
    const listed = run(database, {
      method: "routine.trigger.list",
      parameters: { routineId },
    });
    expect(JSON.stringify([previewed, created, listed])).not.toContain(
      signingSecret,
    );
    expect(everythingStored(database)).not.toContain(signingSecret);
  });

  it("refuses an expired, altered or foreign confirmation and writes nothing", () => {
    const previewed = previewTrigger(database, {
      commandId: "command_t1",
      routineId,
    });
    const refused = (request: RoutineRequest, now?: string) => {
      expect(() => run(database, request, now)).toThrow(conflict);
      expect(triggers(database)).toBe(0);
      expect(receipts(database)).toBe(0);
    };
    // A changed rate is a changed input.
    refused(confirmRequest(previewed, { ratePerMinute: 7 }));
    // A proof the Node never issued.
    const forged = confirmRequest(previewed);
    refused({
      ...forged,
      parameters: { ...forged.parameters, proof: "x".repeat(43) },
    });
    // Past the proof's expiry.
    refused(
      confirmRequest(previewed),
      new Date(Date.parse(previewed.expiresAt) + 1000).toISOString(),
    );
    // The proof is still good for the unchanged confirmation.
    expect(() =>
      run(database, confirmRequest(previewed), tick()),
    ).not.toThrow();
    expect(triggers(database)).toBe(1);
  });

  it("keeps the first secret's trigger when a changed secret retries the same command", () => {
    const previewed = previewTrigger(database, {
      commandId: "command_t1",
      routineId,
    });
    const first = run(database, confirmRequest(previewed));
    const retry = run(
      database,
      confirmRequest(previewed, { signingSecret: "Y".repeat(40) }),
    );
    expect(retry).toMatchObject({ delivery: "duplicate" });
    expect(retry.method === "routine.trigger.create.confirm").toBe(true);
    expect(triggers(database)).toBe(1);
    expect(first).toMatchObject({ delivery: "new" });
  });

  it("refuses a trigger on a disabled or unknown routine, and takes one on a paused routine", () => {
    expect(() =>
      previewTrigger(database, {
        commandId: "command_t1",
        routineId: `routine_${"f".repeat(32)}`,
      }),
    ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
    const routine = createRoutine(database, "command_r2");
    const paused = run(database, {
      method: "routine.pause",
      parameters: {
        commandId: "command_pause",
        expectedRevision: routine.revision,
        routineId: routine.id,
      },
    });
    expect(paused.method).toBe("routine.pause");
    expect(() =>
      previewTrigger(database, {
        commandId: "command_t2",
        routineId: routine.id,
      }),
    ).not.toThrow();
    const disabledRoutine = createRoutine(database, "command_r3");
    const disabling = run(database, {
      method: "routine.disable.preview",
      parameters: {
        commandId: "command_disable",
        expectedRevision: disabledRoutine.revision,
        routineId: disabledRoutine.id,
      },
    });
    if (disabling.method !== "routine.disable.preview") throw new Error("d");
    run(database, {
      method: "routine.disable.confirm",
      parameters: {
        commandId: disabling.commandId,
        expectedRevision: disabling.expectedRevision,
        inputDigest: disabling.inputDigest,
        proof: disabling.proof,
        routineId: disabling.routineId,
      },
    });
    expect(() =>
      previewTrigger(database, {
        commandId: "command_t3",
        routineId: disabledRoutine.id,
      }),
    ).toThrow(expect.objectContaining({ code: "routine_not_active" }));
  });

  it("caps a routine's active triggers and frees a slot when one is disabled", () => {
    const created = Array.from(
      { length: MAX_ACTIVE_ROUTINE_TRIGGERS },
      (_, index) =>
        createTrigger(database, {
          commandId: `command_t${String(index)}`,
          routineId,
        }),
    );
    expect(() =>
      previewTrigger(database, { commandId: "command_over", routineId }),
    ).toThrow(
      expect.objectContaining({ code: "routine_trigger_limit_reached" }),
    );
    const [first] = created;
    if (first === undefined) throw new Error("trigger");
    disableTrigger(database, {
      commandId: "command_off",
      expectedRevision: first.trigger.revision,
      triggerId: first.trigger.id,
    });
    expect(() =>
      previewTrigger(database, { commandId: "command_over", routineId }),
    ).not.toThrow();
  });

  it("lists the newest triggers first, disabled ones included", () => {
    const one = createTrigger(database, { commandId: "command_t1", routineId });
    const two = createTrigger(database, { commandId: "command_t2", routineId });
    disableTrigger(database, {
      commandId: "command_off",
      expectedRevision: one.trigger.revision,
      triggerId: one.trigger.id,
    });
    const listed = run(database, {
      method: "routine.trigger.list",
      parameters: { routineId },
    });
    if (listed.method !== "routine.trigger.list") throw new Error("list");
    expect(listed.triggers.map(({ id, state }) => [id, state])).toEqual([
      [two.trigger.id, "active"],
      [one.trigger.id, "disabled"],
    ]);
    expect(() =>
      run(database, {
        method: "routine.trigger.list",
        parameters: { routineId: `routine_${"f".repeat(32)}` },
      }),
    ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
  });

  it("disables by compare-and-set, once, with one receipt per command", () => {
    const { trigger } = createTrigger(database, {
      commandId: "command_t1",
      routineId,
    });
    const input = {
      commandId: "command_off",
      expectedRevision: trigger.revision,
      triggerId: trigger.id,
    };
    // A stale revision fails and leaves the trigger and the receipts alone.
    expect(() =>
      disableTrigger(database, { ...input, expectedRevision: "5" }),
    ).toThrow(conflict);
    expect(receipts(database)).toBe(1);
    const disabled = disableTrigger(database, input);
    if (disabled.method !== "routine.trigger.disable") throw new Error("off");
    expect(disabled).toMatchObject({
      delivery: "new",
      trigger: { revision: "2", state: "disabled" },
    });
    const again = disableTrigger(database, input);
    expect(again).toMatchObject({ delivery: "duplicate" });
    // A new command cannot disable it a second time.
    expect(() =>
      disableTrigger(database, {
        ...input,
        commandId: "command_off_2",
        expectedRevision: "2",
      }),
    ).toThrow(conflict);
    expect(receipts(database)).toBe(2);
    expect(
      eventTypes(database).filter(
        (type) => type === "routine.trigger.disabled",
      ),
    ).toHaveLength(1);
  });
});
