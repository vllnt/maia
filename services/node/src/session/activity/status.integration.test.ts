import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { insertSession } from "../../testing/port-lease-database.js";
import { listSessions, showSession } from "../storage/index.js";
import {
  claimNextQueuedTurn,
  completeTurn,
  markTurnRunning,
  setTurnSignal,
} from "../turn/storage/index.js";

import {
  markSessionActivity,
  reconcileSessionActivity,
  type TurnSignalChange,
} from "./index.js";
import {
  at,
  EXPIRES,
  openSettleWorld,
  settleHelpers,
  statusTrail,
} from "./testing/settle.js";

describe("session activity settling", () => {
  let database: DatabaseSync;
  let sessionId: string;
  const {
    activate,
    ask,
    close,
    inboxItems,
    liveStatus,
    running,
    send,
    trailFrom,
  } = settleHelpers(() => ({ database, sessionId }));
  beforeEach(() => {
    ({ database, sessionId } = openSettleWorld());
  });
  afterEach(() => {
    database.close();
  });

  describe("status", () => {
    it("leaves a child's outcome to the Session that made it", () => {
      insertSession(database, "session_parent");
      database
        .prepare(
          "INSERT OR REPLACE INTO session_lineage(session_id, role, parent_session_id, depth) VALUES (?, 'worker', 'session_parent', 2)",
        )
        .run(sessionId);
      const turnId = running();
      completeTurn(database, { responseText: "ok", turnId }, at(7));
      expect(liveStatus()?.status).toBe("done");
      expect(inboxItems()).toEqual([]);
    });

    it("names the approval in the event and keeps every word of the prompt out of the journal", () => {
      const canary = "CANARY-7f3a-secret";
      running();
      ask("approval_q", at(7), { kind: "question", summary: canary });
      close("approval_q", at(8));
      ask("approval_c", at(9), { summary: canary });
      const rows = database
        .prepare("SELECT payload_json AS payloadJson FROM domain_events")
        .all()
        .map((row) => String(row.payloadJson));
      expect(rows.some((row) => row.includes(canary))).toBe(false);
      expect(rows).toContain(
        JSON.stringify({
          approvalId: "approval_q",
          from: "working",
          to: "question",
        }),
      );
      expect(trailFrom(-3)).toEqual([
        "working>question(approval_q)",
        "question>working",
        "working>approval(approval_c)",
      ]);
    });

    it("reads a status it cannot decode as unknown, never throws, and re-announces it from unknown", () => {
      running();
      database.exec("UPDATE sessions SET status = 'paused'");
      expect(showSession(database, sessionId).session.status).toBe("unknown");
      expect(
        listSessions(database, {}).items.find((item) => item.id === sessionId)
          ?.status,
      ).toBe("unknown");
      expect(reconcileSessionActivity(database, at(30))).toBe(1);
      expect(trailFrom(-1)).toEqual(["unknown>working"]);
    });

    it("reads a waiting Session whose approval record is unreadable as unknown with no prompt", () => {
      running();
      ask("approval_q", at(7), { kind: "question" });
      database.exec(
        "UPDATE session_approvals SET record_json = '{\"damaged\": true}'",
      );
      expect(liveStatus()).toEqual({ status: "unknown" });
      const { session } = showSession(database, sessionId);
      expect(session.prompt).toBeUndefined();
      expect(session.status).toBe("unknown");
    });

    it("announces nothing and keeps reconciling when an undecodable status meets an unreadable approval", () => {
      running();
      ask("approval_q", at(7), { kind: "question" });
      database.exec(
        "UPDATE sessions SET status = 'paused', status_approval_id = 'approval_q'",
      );
      database.exec(
        "UPDATE session_approvals SET record_json = '{\"damaged\": true}'",
      );
      const before = trailFrom(0);
      expect(liveStatus()).toEqual({ status: "unknown" });
      expect(reconcileSessionActivity(database, at(30))).toBe(0);
      expect(trailFrom(0)).toEqual(before);
    });

    it("reads the status and the prompt on show and list, and the prompt only while waiting", () => {
      running();
      ask("approval_q", at(7), { kind: "question" });
      const { session } = showSession(database, sessionId);
      expect(session.status).toBe("question");
      expect(session.prompt).toEqual({
        approvalId: "approval_q",
        expiresAt: EXPIRES,
        kind: "question",
        options: [
          { label: "run it A", optionId: "option_1" },
          { label: "run it B", optionId: "option_2" },
        ],
        summary: "run it",
      });
      const listed = listSessions(database, {}).items.find(
        (item) => item.id === sessionId,
      );
      expect(listed).toEqual({
        ...session,
        prompt: {
          approvalId: "approval_q",
          expiresAt: EXPIRES,
          kind: "question",
        },
      });
      expect(JSON.stringify(listed)).not.toContain("run it");
      close("approval_q", at(8));
      const after = showSession(database, sessionId).session;
      expect(after.status).toBe("working");
      expect(after.prompt).toBeUndefined();
    });

    it("announces a harness signal, clears it by cause, and lets a prompt outrank it", () => {
      const turnId = running();
      const skip = statusTrail(database, sessionId).length;
      const signal = (change: TurnSignalChange, second: number) =>
        setTurnSignal(database, { ...change, turnId }, at(second));
      expect(signal({ set: "compacting" }, 7)).toBe(true);
      expect(signal({ set: "compacting" }, 8)).toBe(false);
      expect(liveStatus()?.status).toBe("compacting");
      expect(signal({ clear: "rate_limited" }, 9)).toBe(false);
      ask("approval_q", at(10), { kind: "question" });
      expect(liveStatus()?.status).toBe("question");
      close("approval_q", at(11));
      expect(signal({ set: "rate_limited" }, 12)).toBe(true);
      expect(signal({ clear: "compacting" }, 13)).toBe(false);
      expect(showSession(database, sessionId).session.status).toBe(
        "rate_limited",
      );
      expect(signal({ clear: "rate_limited" }, 14)).toBe(true);
      expect(trailFrom(skip)).toEqual([
        "working>compacting",
        "compacting>question(approval_q)",
        "question>compacting",
        "compacting>rate_limited",
        "rate_limited>working",
      ]);
    });

    it("ignores a signal for a turn that is not running, and never carries one to the next turn", () => {
      const turnId = running();
      setTurnSignal(database, { set: "rate_limited", turnId }, at(7));
      completeTurn(database, { responseText: "done", turnId }, at(8));
      expect(liveStatus()?.status).toBe("done");
      const skip = statusTrail(database, sessionId).length;
      const late = (id: string) =>
        setTurnSignal(database, { set: "compacting", turnId: id }, at(9));
      expect(late(turnId)).toBe(false);
      expect(late("turn_missing")).toBe(false);
      expect(trailFrom(skip)).toEqual([]);
      const next = send("command_send_next", "7");
      claimNextQueuedTurn(database, sessionId, at(10));
      markTurnRunning(
        database,
        { runtimeTurnId: "runtime_2", turnId: next },
        at(11),
      );
      expect(liveStatus()?.status).toBe("working");
    });

    it("keeps a signal reported before the turn is recorded as running", () => {
      activate();
      const turnId = send("command_early", "3");
      claimNextQueuedTurn(database, sessionId, at(5));
      const early = { set: "compacting", turnId } as const;
      expect(setTurnSignal(database, early, at(6))).toBe(true);
      markTurnRunning(database, { runtimeTurnId: "runtime_1", turnId }, at(7));
      expect(liveStatus()?.status).toBe("compacting");
    });

    it("reads a stored signal it does not know as an unknown status", () => {
      const turnId = running();
      inImmediateTransaction(database, () => {
        database
          .prepare(
            "UPDATE session_turns SET signal = 'thinking' WHERE turn_id = ?",
          )
          .run(turnId);
        markSessionActivity(database, sessionId, at(7));
      });
      expect(liveStatus()).toEqual({ status: "unknown" });
      expect(statusTrail(database, sessionId).at(-1)).toBe("working>unknown");
    });

    it("replaces an unreadable signal with a known status", () => {
      const turnId = running();
      const signal = (change: TurnSignalChange, second: number) =>
        setTurnSignal(database, { ...change, turnId }, at(second));
      expect(signal({ set: "unknown" }, 7)).toBe(true);
      expect(liveStatus()).toEqual({ status: "unknown" });
      expect(signal({ clear: "compacting" }, 8)).toBe(true);
      expect(liveStatus()?.status).toBe("working");
      expect(signal({ clear: "compacting" }, 9)).toBe(false);
    });

    it.each(["compacting", "rate_limited"] as const)(
      "keeps a stored %s when an unreadable signal is cleared",
      (name) => {
        const turnId = running();
        const signal = (change: TurnSignalChange, second: number) =>
          setTurnSignal(database, { ...change, turnId }, at(second));
        expect(signal({ set: name }, 7)).toBe(true);
        expect(signal({ clear: "unknown" }, 8)).toBe(false);
        expect(liveStatus()?.status).toBe(name);
      },
    );

    it("announces a Session whose checkpoint is missing once at start", () => {
      running();
      database
        .prepare("UPDATE sessions SET status = NULL, status_approval_id = NULL")
        .run();
      expect(reconcileSessionActivity(database, at(30))).toBe(1);
      expect(reconcileSessionActivity(database, at(31))).toBe(0);
      expect(statusTrail(database, sessionId).at(-1)).toBe("null>working");
    });
  });
});

const MUTATIONS = 2000;
const P95_CEILING_MILLISECONDS = 20;

const percentile95 = (samples: readonly number[]): number =>
  samples.toSorted((left, right) => left - right)[
    Math.ceil(0.95 * samples.length) - 1
  ] ?? Number.NaN;

/** One mutation per Session state flip; `settled` adds the mark, so the hook derives, appends and checkpoints. */
const flips = (database: DatabaseSync, settled: boolean): number[] =>
  Array.from({ length: MUTATIONS }, (_, index) => {
    const started = performance.now();
    inImmediateTransaction(database, () => {
      database
        .prepare("UPDATE sessions SET state = ? WHERE session_id = 'bench'")
        .run(index % 2 === 0 ? "stopped" : "idle");
      if (settled) markSessionActivity(database, "bench", at(0));
    });
    return performance.now() - started;
  });

describe("activity overhead", () => {
  it.runIf(process.env.MAIA_NODE_RUN_EVENT_BENCHMARK === "1")(
    "settles an activity-changing mutation within the append ceiling",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "maia-activity-bench-"));
      try {
        const database = new DatabaseSync(join(directory, "node.sqlite"));
        configureDatabase(database);
        applyMigrations(database, LATEST_SCHEMA_VERSION, at(0));
        insertSession(database, "bench");
        const plain = flips(database, false);
        const journalBytes = (): number =>
          Number(
            database
              .prepare("SELECT payload_bytes AS n FROM event_journal_meta")
              .get()?.n,
          );
        const bytesBefore = journalBytes();
        const settled = flips(database, true);
        const bytesPerMutation = (journalBytes() - bytesBefore) / MUTATIONS;
        const events = Number(
          database
            .prepare(
              "SELECT count(*) AS n FROM domain_events WHERE aggregate_type = 'session-activity'",
            )
            .get()?.n,
        );
        process.stdout.write(
          `${JSON.stringify({
            bytesPerMutation,
            events,
            mutations: MUTATIONS,
            plainP95Ms: percentile95(plain),
            settledP95Ms: percentile95(settled),
          })}\n`,
        );
        expect(events).toBe(MUTATIONS);
        expect(percentile95(settled)).toBeLessThanOrEqual(
          P95_CEILING_MILLISECONDS,
        );
        database.close();
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
    120_000,
  );
});
