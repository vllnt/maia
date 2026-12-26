import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listObservationRecords } from "../events/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  completeSessionActivation,
  listSessionEvents,
  resumeSession,
} from "../session/storage/index.js";
import {
  lastTurnFailedSql,
  listHoldFenceSessions,
  sessionLifecycleRequestDigest,
  showSession,
} from "../session/storage/record/index.js";
import {
  claimNextQueuedTurn,
  markTurnRunning,
  showTurn,
} from "../session/turn/storage/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
} from "../testing/database/index.js";

import { findActiveHold } from "./admission.js";
import { executeHoldStoreRequest } from "./store.js";
import {
  actorId,
  confirm,
  context,
  createIdleSession,
  earlier,
  makeReadySession,
  place,
  preview,
  project,
  release,
  resetClock,
  run,
  send,
  start,
  tick,
} from "./testing/store.js";

describe("emergency hold store", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    resetClock();
    database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
  });

  afterEach(() => {
    database.close();
  });

  it("previews, confirms, rejects matching admissions by name and releases", () => {
    const sessionId = makeReadySession(database, "ready");
    const idle = createIdleSession(database, "command_create_idle");
    const placed = place(database, {
      commandId: "command_hold",
      running: "keep",
      targets: [project],
    });
    expect(placed).toMatchObject({
      delivery: "new",
      hold: { revision: "1", running: "keep", state: "active" },
      receipt: { method: "hold.place.confirm", target: { type: "hold" } },
      stoppedSessionIds: [],
    });
    const holdId = placed.hold.id;
    const held = expect.objectContaining({
      code: "held",
      message: expect.stringContaining(holdId),
    });
    expect(() => createIdleSession(database, "command_create_held")).toThrow(
      held,
    );
    expect(() => start(database, idle, "command_start_held")).toThrow(held);
    expect(() => send(database, sessionId, "command_turn_held")).toThrow(held);
    expect(showSession(database, sessionId).session.state).toBe("running");

    expect(release(database, holdId, "command_release")).toMatchObject({
      delivery: "new",
      hold: { id: holdId, revision: "2", state: "released" },
      method: "hold.release.confirm",
    });
    expect(findActiveHold(database, { projectId: project.id })).toBeUndefined();
    expect(start(database, idle, "command_start_released").delivery).toBe(
      "new",
    );
    expect(send(database, sessionId, "command_turn_released").state).toBe(
      "queued",
    );
    const events = listObservationRecords(database, {
      afterCursor: "0",
      limit: 64,
    })
      .filter((event) => event.aggregateType === "hold")
      .map((event) => [event.eventType, event.recordedAt.length > 0]);
    expect(events).toEqual([
      ["hold.placed", true],
      ["hold.released", true],
    ]);
  });

  it("stops the previewed Sessions in the hold transaction with typed outcomes", () => {
    const sessionId = makeReadySession(database, "busy");
    const running = send(database, sessionId, "command_turn_running");
    claimNextQueuedTurn(database, sessionId, tick());
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn", turnId: running.id },
      tick(),
    );
    const queued = send(database, sessionId, "command_turn_queued");
    const previewed = preview(database, {
      commandId: "command_hold_stop",
      running: "stop",
      targets: [project],
    });
    expect(previewed.sessions).toEqual([
      { projectId: project.id, sessionId, state: "running" },
    ]);
    const placed = confirm(database, previewed);

    expect(placed.stoppedSessionIds).toEqual([sessionId]);
    expect(showSession(database, sessionId).session.state).toBe("stopped");
    expect(showTurn(database, running.id).turn).toMatchObject({
      failureReason: "runtime_exited",
      state: "outcome-unknown",
    });
    expect(showTurn(database, queued.id).turn).toMatchObject({
      failureReason: "turn_rejected",
      state: "failed",
    });
    const stopEvent = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId,
    }).items.at(-1);
    expect(stopEvent).toMatchObject({
      commandId: "command_hold_stop",
      eventType: "session.stopped",
    });
    expect(JSON.stringify(stopEvent)).toContain(placed.hold.id);
    const parameters = {
      commandId: "command_resume_held",
      expectedRevision: showSession(database, sessionId).session.revision,
      sessionId,
    };
    expect(() =>
      resumeSession(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionLifecycleRequestDigest(
            "session.resume",
            parameters,
          ),
        },
        tick(),
      ),
    ).toThrow(expect.objectContaining({ code: "held" }));
  });

  it("raises no turn_failed attention for the turn a hold stopped, after release and resume", () => {
    const sessionId = makeReadySession(database, "held");
    const running = send(database, sessionId, "command_turn_held");
    claimNextQueuedTurn(database, sessionId, tick());
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_held", turnId: running.id },
      tick(),
    );
    const placed = place(database, {
      commandId: "command_hold_turn",
      running: "stop",
      targets: [project],
    });
    expect(showTurn(database, running.id).turn.state).toBe("outcome-unknown");
    release(database, placed.hold.id, "command_release_turn");
    const parameters = {
      commandId: "command_resume_released",
      expectedRevision: showSession(database, sessionId).session.revision,
      sessionId,
    };
    resumeSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionLifecycleRequestDigest(
          "session.resume",
          parameters,
        ),
      },
      tick(),
    );
    const resumed = completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_held",
        runtimeThreadId: "runtime_thread_held",
        sessionId,
      },
      tick(),
    );
    const flagged = database
      .prepare(
        `SELECT ${lastTurnFailedSql("s.session_id")} AS flagged
         FROM sessions s WHERE s.session_id = ?`,
      )
      .get(sessionId)?.flagged;
    expect([resumed.state, flagged]).toEqual(["running", 0]);
  });

  it("rolls the hold back when a Session cannot stop, keeping the preview usable", () => {
    const sessionId = makeReadySession(database, "stuck");
    const previewed = preview(database, {
      commandId: "command_hold_stuck",
      running: "stop",
      targets: [project],
    });
    const request = {
      method: "hold.place.confirm",
      parameters: {
        commandId: previewed.commandId,
        inputDigest: previewed.inputDigest,
        proof: previewed.proof,
        reason: previewed.reason,
        running: previewed.running,
        targets: previewed.targets,
      },
    } as const;
    expect(() =>
      executeHoldStoreRequest(
        {
          actorId,
          database,
          fence: {
            list: listHoldFenceSessions,
            stop: () => {
              throw makeNodeRuntimeError("storage_conflict", "stuck");
            },
          },
          now: tick(),
        },
        request,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(findActiveHold(database, { projectId: project.id })).toBeUndefined();
    expect(showSession(database, sessionId).session.state).toBe("running");
    expect(confirm(database, previewed).stoppedSessionIds).toEqual([sessionId]);
  });

  it("rejects a confirmation whose mode or targets differ from the preview", () => {
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    const previewed = preview(database, {
      commandId: "command_hold_tamper",
      running: "stop",
      targets: [project],
    });
    [
      { ...previewed, running: "keep" as const },
      {
        ...previewed,
        targets: [project, { id: "project_02", kind: "project" as const }],
      },
    ].forEach((tampered) => {
      expect(() => confirm(database, tampered)).toThrow(
        expect.objectContaining({ code: "storage_conflict" }),
      );
    });
    expect(findActiveHold(database, { projectId: project.id })).toBeUndefined();
    expect(confirm(database, previewed).hold.running).toBe("stop");
  });

  it("refuses a stop confirmation when a Session started after the preview", () => {
    const previewed = preview(database, {
      commandId: "command_hold_late",
      running: "stop",
      targets: [project],
    });
    makeReadySession(database, "late");
    expect(() => confirm(database, previewed)).toThrow(
      expect.objectContaining({ code: "storage_conflict", retryable: true }),
    );
    expect(findActiveHold(database, { projectId: project.id })).toBeUndefined();
  });

  it("replays an exact confirmation and rejects stale, forged or reused proofs", () => {
    const previewed = preview(database, {
      commandId: "command_hold_replay",
      running: "keep",
      targets: [project],
    });
    const forged = { ...previewed, inputDigest: `sha256:${"0".repeat(64)}` };
    expect(() => confirm(database, forged)).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
    expect(() =>
      confirm(database, { ...previewed, reason: "Other reason" }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    const placed = confirm(database, previewed);
    expect(confirm(database, previewed)).toEqual({
      ...placed,
      delivery: "duplicate",
    });
    expect(() =>
      confirm(database, { ...previewed, commandId: "command_hold_reuse" }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    const expiring = preview(database, {
      commandId: "command_hold_expired",
      running: "keep",
      targets: [project],
    });
    expect(() => confirm(database, expiring, expiring.expiresAt)).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
  });

  it.each([
    ["another actor", { actorId: "actor_other" }],
    ["a time before its preview was issued", undefined],
  ] as const)(
    "refuses a place confirmation from %s and places nothing",
    (_case, override) => {
      const previewed = preview(database, {
        commandId: "command_hold_bound",
        running: "keep",
        targets: [project],
      });
      const request = {
        method: "hold.place.confirm",
        parameters: {
          commandId: previewed.commandId,
          inputDigest: previewed.inputDigest,
          proof: previewed.proof,
          reason: previewed.reason,
          running: previewed.running,
          targets: previewed.targets,
        },
      } as const;
      const refused = {
        ...context(database, earlier(previewed.issuedAt)),
        ...override,
        ...(override === undefined ? {} : { now: tick() }),
      };
      expect(() => executeHoldStoreRequest(refused, request)).toThrow(
        expect.objectContaining({ code: "storage_conflict" }),
      );
      expect(
        findActiveHold(database, { projectId: project.id }),
      ).toBeUndefined();
      expect(confirm(database, previewed).delivery).toBe("new");
    },
  );

  it.each([
    ["another actor", { actorId: "actor_other" }],
    ["a time before its preview was issued", undefined],
  ] as const)(
    "refuses a release confirmation from %s and keeps the hold",
    (_case, override) => {
      const placed = place(database, {
        commandId: "command_hold_release_bound",
        running: "keep",
        targets: [project],
      });
      const previewed = run(database, {
        method: "hold.release.preview",
        parameters: {
          commandId: "command_release_bound",
          expectedRevision: "1",
          holdId: placed.hold.id,
        },
      });
      if (previewed.method !== "hold.release.preview")
        throw new Error("preview");
      const request = {
        method: "hold.release.confirm",
        parameters: {
          commandId: "command_release_bound",
          expectedRevision: "1",
          holdId: placed.hold.id,
          inputDigest: previewed.inputDigest,
          proof: previewed.proof,
        },
      } as const;
      const refused = {
        ...context(database, earlier(previewed.issuedAt)),
        ...override,
        ...(override === undefined ? {} : { now: tick() }),
      };
      expect(() => executeHoldStoreRequest(refused, request)).toThrow(
        expect.objectContaining({ code: "storage_conflict" }),
      );
      expect(findActiveHold(database, { projectId: project.id })?.holdId).toBe(
        placed.hold.id,
      );
      expect(run(database, request).method).toBe("hold.release.confirm");
      expect(
        findActiveHold(database, { projectId: project.id }),
      ).toBeUndefined();
    },
  );

  it("fails closed on unknown targets and on a stale or repeated release", () => {
    expect(() =>
      preview(database, {
        commandId: "command_hold_unknown",
        running: "keep",
        targets: [{ id: "project_missing", kind: "project" }],
      }),
    ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
    const placed = place(database, {
      commandId: "command_hold_release",
      running: "keep",
      targets: [project],
    });
    expect(() =>
      run(database, {
        method: "hold.release.preview",
        parameters: {
          commandId: "command_release_stale",
          expectedRevision: "2",
          holdId: placed.hold.id,
        },
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    release(database, placed.hold.id, "command_release_once");
    expect(() =>
      release(database, placed.hold.id, "command_release_twice"),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
  });

  it("holds exact targets only and lists holds by state in pages", () => {
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    const first = place(database, {
      commandId: "command_hold_first",
      running: "keep",
      targets: [project],
    });
    place(database, {
      commandId: "command_hold_second",
      running: "keep",
      targets: [project],
    });
    expect(
      findActiveHold(database, { projectId: "project_02" }),
    ).toBeUndefined();
    expect(findActiveHold(database, { projectId: project.id })).toMatchObject({
      holdId: first.hold.id,
    });
    release(database, first.hold.id, "command_release_first");
    expect(findActiveHold(database, { projectId: project.id })).toBeDefined();

    const page = run(database, {
      method: "hold.list",
      parameters: { limit: 1 },
    });
    if (page.method !== "hold.list") throw new Error("list");
    expect(page.items.map((hold) => hold.state)).toEqual(["released"]);
    expect(page.nextCursor).toBeDefined();
    const active = run(database, {
      method: "hold.list",
      parameters: { limit: 10, state: "active" },
    });
    if (active.method !== "hold.list") throw new Error("list");
    expect(active.items).toHaveLength(1);
    expect(active.nextCursor).toBeUndefined();
    expect(() =>
      run(database, {
        method: "hold.list",
        parameters: { afterCursor: "forged", limit: 1 },
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
  });
});
