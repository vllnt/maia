import { DatabaseSync } from "node:sqlite";

import { EXECUTOR_IDS, sessionContextBreakdownSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import { seedTestAgent } from "../../../testing/agent.js";
import { seedTestConnection } from "../../../testing/connection-access.js";
import { seedSessionTestWorkspace } from "../../../testing/database.js";

import {
  readSessionContextBreakdown,
  reconcileContextBreakdown,
} from "./context-breakdown.js";

const NOW = "2026-12-01T10:00:00.000Z";
const SESSION_ID = "session_ctx_01";

const openSeeded = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  configureDatabase(db);
  applyMigrations(db, LATEST_SCHEMA_VERSION, NOW);
  seedSessionTestWorkspace(db, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  db.prepare(
    `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
       profile, state, revision, created_at, updated_at)
     VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
  ).run(SESSION_ID, NOW, NOW);
  return db;
};

const insertReceipt = (db: DatabaseSync, commandId: string) => {
  db.prepare(
    `INSERT OR IGNORE INTO command_receipts(
       command_id, receipt_id, method, request_digest, result_json,
       event_cursor, created_at, actor_id, target_type, target_id
     ) VALUES (?, ?, 'turn.send', ?, '{}', 1, ?, 'actor_local_user', 'session', ?)`,
  ).run(commandId, `receipt_${commandId}`, "a".repeat(64), NOW, SESSION_ID);
};

const insertTurn = (
  db: DatabaseSync,
  input: {
    readonly activationCommandId?: string;
    readonly harness?: string;
    readonly id: string;
    readonly inputText: string;
    readonly model?: string;
    readonly requestedModel?: string;
    readonly responseText?: string;
    readonly runtimeThreadId?: string;
    readonly state?: string;
    readonly tokenUsage?: object;
  },
) => {
  const commandId = `cmd_${input.id}`;
  insertReceipt(db, commandId);
  const state = input.state ?? "completed";
  db.prepare(
    `INSERT INTO session_turns(
       turn_id, session_id, command_id, state, input_text, runtime_turn_id, response_text,
       token_usage_json, harness, model, requested_model, activation_command_id, runtime_thread_id,
       revision, session_revision, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), CASE WHEN ? = 'completed' THEN ? ELSE NULL END,
       NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), 1, 1, ?, ?)`,
  ).run(
    input.id,
    SESSION_ID,
    commandId,
    state,
    input.inputText,
    state === "queued" ? "" : `rt_${input.id}`,
    state,
    input.responseText ?? "",
    input.tokenUsage === undefined ? "" : JSON.stringify(input.tokenUsage),
    input.harness ?? "",
    input.model ?? "",
    input.requestedModel ?? "",
    input.activationCommandId ?? "",
    input.runtimeThreadId ?? "",
    NOW,
    NOW,
  );
};

const insertStreamItem = (
  db: DatabaseSync,
  input: {
    readonly item: object;
    readonly sequence: number;
    readonly turnId: string;
  },
) => {
  const { item, sequence, turnId } = input;
  db.prepare(
    `INSERT INTO session_stream_records(
       session_id, sequence, record_type, turn_id, item_id, epoch, record_json, recorded_at
     ) VALUES (?, ?, 'item.completed', ?, ?, 'epoch_1', ?, ?)`,
  ).run(
    SESSION_ID,
    sequence,
    turnId,
    `item_${String(sequence)}`,
    JSON.stringify({
      epoch: "epoch_1",
      item,
      itemId: `item_${String(sequence)}`,
      recordedAt: NOW,
      schemaVersion: 1,
      sequence,
      sessionId: SESSION_ID,
      status: "completed",
      turnId,
      type: "item.completed",
    }),
    NOW,
  );
};

describe("reconcileContextBreakdown", () => {
  it("puts positive residual into other (Unattributed) and preserves overflow percentages", () => {
    const reported = reconcileContextBreakdown({
      categories: { messages: 180, system: 60, toolOutputs: 60, tools: 110 },
      compacted: false,
      reportedTokens: 500,
      windowTokens: 1000,
    });
    expect(reported).toEqual({
      basis: "reported",
      segments: [
        { basis: "estimated", kind: "system", percent: 6, tokens: 60 },
        { basis: "estimated", kind: "tools", percent: 11, tokens: 110 },
        { basis: "estimated", kind: "messages", percent: 18, tokens: 180 },
        { basis: "estimated", kind: "tool_outputs", percent: 6, tokens: 60 },
        { basis: "estimated", kind: "other", percent: 9, tokens: 90 },
      ],
      totalTokens: 500,
      windowTokens: 1000,
    });

    const overflow = reconcileContextBreakdown({
      categories: { messages: 600, system: 100, toolOutputs: 0, tools: 0 },
      compacted: false,
      reportedTokens: 1100,
      windowTokens: 1000,
    });
    expect(overflow?.segments.reduce((s, x) => s + x.tokens, 0)).toBe(1100);
    expect(overflow?.segments.reduce((s, x) => s + x.percent, 0)).toBeCloseTo(
      110,
      1,
    );
  });

  it("flags overestimation and normalizes shares with deterministic largest-remainder rounding", () => {
    const result = reconcileContextBreakdown({
      categories: { messages: 100, system: 100, toolOutputs: 100, tools: 0 },
      compacted: false,
      reportedTokens: 10,
      windowTokens: 100,
    });
    expect(result?.overestimated).toBe(true);
    expect(result?.segments.reduce((s, x) => s + x.tokens, 0)).toBe(10);
    expect(result?.segments.map((s) => [s.kind, s.tokens])).toEqual([
      ["system", 4],
      ["messages", 3],
      ["tool_outputs", 3],
    ]);

    const zeroWindow = reconcileContextBreakdown({
      categories: { messages: 250, system: 0, toolOutputs: 0, tools: 0 },
      compacted: false,
      reportedTokens: 500,
      windowTokens: 0,
    });
    expect(zeroWindow?.windowTokens).toBeUndefined();
    expect(zeroWindow?.segments).toEqual([
      { basis: "estimated", kind: "messages", percent: 50, tokens: 250 },
      { basis: "estimated", kind: "other", percent: 50, tokens: 250 },
    ]);
  });
});

describe("readSessionContextBreakdown", () => {
  it("omits breakdown at zero model turns even when prompts and tools are configured", () => {
    const db = openSeeded();
    const agentId = `agent_${"a".repeat(32)}`;
    seedTestAgent(db, { agentId, projectId: "project_01" });
    db.prepare(
      "INSERT INTO session_agents(session_id, agent_id, agent_revision) VALUES (?, ?, 1)",
    ).run(SESSION_ID, agentId);
    db.prepare(
      "INSERT INTO session_tool_selections(session_id, tools_json) VALUES (?, ?)",
    ).run(SESSION_ID, JSON.stringify(["inbox"]));
    insertTurn(db, {
      id: "turn_queued",
      inputText: "waiting",
      state: "queued",
    });

    expect(readSessionContextBreakdown(db, SESSION_ID)).toBeUndefined();
    db.close();
  });

  it("reconciles reported context, counts text-only attachments and avoids echo/follower double counts", () => {
    const db = openSeeded();
    const canary = "CANARY_SECRET_PROMPT_PATH_9911";
    insertReceipt(db, "cmd_proj");
    db.prepare(
      `INSERT INTO project_instructions(project_id, revision, text, digest, updated_at, command_id)
       VALUES ('project_01', 1, ?, ?, ?, 'cmd_proj')`,
    ).run(`${canary} `.repeat(20), `sha256:${"b".repeat(64)}`, NOW);

    insertTurn(db, {
      id: "turn_1",
      inputText: `${canary} user prompt`.repeat(8),
      responseText: `${canary} assistant reply`.repeat(8),
      tokenUsage: {
        cachedInputTokens: 100,
        contextTokens: 5000,
        contextWindow: 10_000,
        inputTokens: 5000,
        outputTokens: 200,
        reasoningOutputTokens: 0,
        totalTokens: 5200,
      },
    });
    // Text attachment counted; binary image excluded from messages estimate.
    db.prepare(
      `INSERT INTO session_turn_attachments(turn_id, ordinal, session_id, name, media_type, byte_length, sha256, content)
       VALUES ('turn_1', 0, ?, 'notes.txt', 'text/plain', 400, ?, zeroblob(400)),
              ('turn_1', 1, ?, 'pic.png', 'image/png', 4000, ?, zeroblob(4000))`,
    ).run(SESSION_ID, "c".repeat(64), SESSION_ID, "d".repeat(64));

    // Ignore user echo; count assistant message once (suppressing response_text fallback),
    // count inline HTML and tool_call, omit file-follower HTML.
    insertStreamItem(db, {
      item: {
        kind: "message",
        role: "user",
        text: `<maia-project-instructions>${canary.repeat(50)}</maia-project-instructions>`,
      },
      sequence: 1,
      turnId: "turn_1",
    });
    insertStreamItem(db, {
      item: {
        kind: "message",
        role: "assistant",
        text: "A".repeat(400),
      },
      sequence: 2,
      turnId: "turn_1",
    });
    insertStreamItem(db, {
      item: {
        kind: "tool_call",
        name: "search",
        output: "B".repeat(800),
      },
      sequence: 3,
      turnId: "turn_1",
    });
    insertStreamItem(db, {
      item: {
        file: {
          byteLength: 4000,
          digest: `sha256:${"e".repeat(64)}`,
          path: `out/${canary}.html`,
        },
        html: "X".repeat(4000),
        kind: "html",
      },
      sequence: 4,
      turnId: "turn_1",
    });
    insertStreamItem(db, {
      item: {
        html: "Y".repeat(400),
        kind: "html",
      },
      sequence: 5,
      turnId: "turn_1",
    });

    const result = readSessionContextBreakdown(db, SESSION_ID);
    expect(result).toBeDefined();
    expect(sessionContextBreakdownSchema.parse(result)).toEqual(result);
    expect(result?.basis).toBe("reported");
    expect(result?.totalTokens).toBe(5000);
    expect(result?.windowTokens).toBe(10_000);
    expect(result?.segments.reduce((s, x) => s + x.tokens, 0)).toBe(5000);
    const byKind = new Map(result?.segments.map((s) => [s.kind, s.tokens]));
    // tool_outputs = tool_call (6 + 800 = 806 B) + inline html (400 B) = 1206 B => 302 tokens (follower HTML excluded).
    expect(byKind.get("tool_outputs")).toBe(Math.ceil((6 + 800 + 400) / 4));
    // Synthetic canary never leaks into serialized output.
    expect(JSON.stringify(result)).not.toContain(canary);
    db.close();
  });

  it("suppresses pre-boundary usage after turn.compacted and excludes boundary categories", () => {
    const db = openSeeded();
    insertTurn(db, {
      id: "turn_1",
      inputText: "P".repeat(2000),
      responseText: "R".repeat(2000),
      tokenUsage: {
        cachedInputTokens: 0,
        contextTokens: 9000,
        contextWindow: 10_000,
        inputTokens: 9000,
        outputTokens: 500,
        reasoningOutputTokens: 0,
        totalTokens: 9500,
      },
    });
    insertReceipt(db, "cmd_compact");
    db.prepare(
      `INSERT INTO domain_events(
         event_id, source, event_type, schema_version, ts_ms, recorded_at,
         aggregate_type, aggregate_id, aggregate_sequence, payload_json
       ) VALUES (?, 'session', 'turn.compacted', 1, 1000, ?, 'session', ?, 1, ?)`,
    ).run(
      `event_${"0".repeat(26)}`,
      NOW,
      SESSION_ID,
      JSON.stringify({ trigger: "manual", turnId: "turn_1" }),
    );

    // Pre-boundary / boundary turn has no post-compaction sample yet -> omitted.
    expect(readSessionContextBreakdown(db, SESSION_ID)).toBeUndefined();

    // Post-compaction turn arrives -> reported with compacted: true, turn_1 excluded, summary in other.
    insertTurn(db, {
      id: "turn_2",
      inputText: "short",
      responseText: "ok",
      tokenUsage: {
        cachedInputTokens: 0,
        contextTokens: 2000,
        contextWindow: 10_000,
        inputTokens: 2000,
        outputTokens: 20,
        reasoningOutputTokens: 0,
        totalTokens: 2020,
      },
    });
    const post = readSessionContextBreakdown(db, SESSION_ID);
    expect(post?.compacted).toBe(true);
    expect(post?.totalTokens).toBe(2000);
    const messages =
      post?.segments.find((s) => s.kind === "messages")?.tokens ?? 0;
    const other = post?.segments.find((s) => s.kind === "other")?.tokens ?? 0;
    expect(messages).toBeLessThan(20);
    expect(other).toBeGreaterThan(1900);
    db.close();
  });

  it("omits stale reported counts after model switch and supports windowless estimates", () => {
    const db = openSeeded();
    // Windowless harness (e.g. completed turn with token_usage_json NULL).
    insertTurn(db, {
      id: "turn_est",
      inputText: "H".repeat(400),
      responseText: "A".repeat(400),
    });
    const est = readSessionContextBreakdown(db, SESSION_ID);
    expect(est?.basis).toBe("estimated");
    expect(est?.windowTokens).toBeUndefined();
    expect(est?.totalTokens).toBe(200);
    expect(est?.segments.some((s) => s.kind === "other")).toBe(false);

    // Bind a different model than the latest turn -> stale, omitted until matched.
    insertTurn(db, {
      harness: EXECUTOR_IDS.codex,
      id: "turn_old_model",
      inputText: "hi",
      model: "model-alpha",
      tokenUsage: {
        cachedInputTokens: 0,
        contextTokens: 1000,
        contextWindow: 8000,
        inputTokens: 1000,
        outputTokens: 10,
        reasoningOutputTokens: 0,
        totalTokens: 1010,
      },
    });
    const connectionId = seedTestConnection(db, "exec-test", {
      executor: EXECUTOR_IDS.codex,
    });
    db.prepare(
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, model, created_at)
       VALUES (?, ?, ?, 'model-beta', ?)`,
    ).run(SESSION_ID, EXECUTOR_IDS.codex, connectionId, NOW);
    db.prepare(
      "UPDATE sessions SET runtime = 'codex', profile = 'codex' WHERE session_id = ?",
    ).run(SESSION_ID);
    expect(readSessionContextBreakdown(db, SESSION_ID)).toBeUndefined();
    db.close();
  });

  it("handles aliased requested_model matches, live session.settings.set overrides, and Vendor->Pi switches", () => {
    const db = openSeeded();
    const connectionId = seedTestConnection(db, "exec-alias", {
      executor: EXECUTOR_IDS.codex,
    });
    db.prepare(
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, model, created_at)
       VALUES (?, ?, ?, 'model-alias', ?)`,
    ).run(SESSION_ID, EXECUTOR_IDS.codex, connectionId, NOW);
    db.prepare(
      "UPDATE sessions SET runtime = 'codex', profile = 'codex' WHERE session_id = ?",
    ).run(SESSION_ID);
    insertTurn(db, {
      harness: EXECUTOR_IDS.codex,
      id: "turn_aliased",
      inputText: "hello",
      model: "model-canonical-2026",
      requestedModel: "model-alias",
      tokenUsage: {
        cachedInputTokens: 0,
        contextTokens: 1000,
        contextWindow: 10_000,
        inputTokens: 1000,
        outputTokens: 50,
        reasoningOutputTokens: 0,
        totalTokens: 1050,
      },
    });
    // Aliased model matches requested_model -> NOT stale.
    expect(readSessionContextBreakdown(db, SESSION_ID)?.totalTokens).toBe(1000);

    // Live session.settings.set writes sessions.executor_model, marking the prior turn stale.
    db.prepare(
      "UPDATE sessions SET executor_model = 'model-gamma' WHERE session_id = ?",
    ).run(SESSION_ID);
    expect(readSessionContextBreakdown(db, SESSION_ID)).toBeUndefined();

    // Restore matching executor_model, then switch Vendor -> Pi (session_current_binding becomes NULL).
    db.prepare(
      "UPDATE sessions SET executor_model = 'model-alias' WHERE session_id = ?",
    ).run(SESSION_ID);
    expect(readSessionContextBreakdown(db, SESSION_ID)?.totalTokens).toBe(1000);
    db.prepare(
      "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc', executor_model = NULL WHERE session_id = ?",
    ).run(SESSION_ID);
    expect(readSessionContextBreakdown(db, SESSION_ID)).toBeUndefined();
    db.close();
  });

  it("excludes latest turn final assistant reply from reported-input messages while keeping prior turns", () => {
    const db = openSeeded();
    insertTurn(db, {
      id: "turn_long_reply",
      inputText: "short prompt",
      responseText: "R".repeat(20_000),
      tokenUsage: {
        cachedInputTokens: 0,
        contextTokens: 500,
        contextWindow: 10_000,
        inputTokens: 500,
        outputTokens: 5000,
        reasoningOutputTokens: 0,
        totalTokens: 5500,
      },
    });
    insertStreamItem(db, {
      item: { kind: "message", role: "assistant", text: "R".repeat(20_000) },
      sequence: 1,
      turnId: "turn_long_reply",
    });

    const first = readSessionContextBreakdown(db, SESSION_ID);
    expect(first?.overestimated).toBeUndefined();
    expect(first?.totalTokens).toBe(500);
    const firstMessages =
      first?.segments.find((s) => s.kind === "messages")?.tokens ?? 0;
    expect(firstMessages).toBe(
      Math.ceil(Buffer.byteLength("short prompt") / 4),
    );

    // Once turn 2 settles, turn 1's assistant reply counts in turn 2's input, while turn 2 omits its own reply.
    insertTurn(db, {
      id: "turn_second",
      inputText: "follow up",
      responseText: "S".repeat(20_000),
      tokenUsage: {
        cachedInputTokens: 0,
        contextTokens: 8000,
        contextWindow: 100_000,
        inputTokens: 8000,
        outputTokens: 5000,
        reasoningOutputTokens: 0,
        totalTokens: 13_000,
      },
    });
    insertStreamItem(db, {
      item: { kind: "message", role: "assistant", text: "S".repeat(20_000) },
      sequence: 2,
      turnId: "turn_second",
    });

    const second = readSessionContextBreakdown(db, SESSION_ID);
    expect(second?.overestimated).toBeUndefined();
    const secondMessages =
      second?.segments.find((s) => s.kind === "messages")?.tokens ?? 0;
    expect(secondMessages).toBeGreaterThanOrEqual(5000);
    expect(secondMessages).toBeLessThan(5500);
    db.close();
  });

  it("uses indexed query plans without full-table scans", () => {
    const db = openSeeded();
    const plans = [
      `EXPLAIN QUERY PLAN SELECT sequence FROM session_turns WHERE session_id = ? ORDER BY sequence DESC LIMIT 64`,
      `EXPLAIN QUERY PLAN SELECT event_type FROM (SELECT * FROM domain_events WHERE aggregate_type = 'session' AND aggregate_id = ? ORDER BY aggregate_sequence DESC LIMIT 128) WHERE event_type = 'turn.compacted' ORDER BY aggregate_sequence DESC LIMIT 1`,
      `EXPLAIN QUERY PLAN SELECT media_type, byte_length FROM session_turn_attachments WHERE session_id = ? AND turn_id IN (SELECT value FROM json_each(?))`,
      `EXPLAIN QUERY PLAN SELECT turn_id, record_json FROM session_stream_records INDEXED BY session_stream_records_turns WHERE record_type = 'item.completed' AND session_id = ? AND turn_id IN (SELECT value FROM json_each(?)) ORDER BY sequence DESC LIMIT 512`,
    ].map((sql, index) => {
      const stmt = db.prepare(sql);
      const rows =
        index < 2
          ? stmt.all(SESSION_ID)
          : stmt.all(SESSION_ID, JSON.stringify(["turn_1"]));
      return rows
        .map((r) => String((r as { detail?: unknown }).detail ?? ""))
        .join(" | ");
    });
    expect(plans[0]).toContain("session_turns_session_sequence");
    expect(plans[1]).toContain("domain_events_aggregate_sequence");
    expect(plans[2]).toContain("session_turn_attachments_session");
    expect(plans[3]).toContain("session_stream_records_turns");
    plans.forEach((plan) => {
      expect(plan).not.toMatch(
        /\bSCAN (?:session_turns|domain_events|session_turn_attachments|session_stream_records)\b/u,
      );
    });
    db.close();
  });
});
