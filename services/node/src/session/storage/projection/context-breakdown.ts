import type { DatabaseSync } from "node:sqlite";

import {
  EXECUTOR_IDS,
  isTextTurnAttachment,
  SESSION_TOOL_GROUP_IDS,
  type SessionContextBreakdown,
  type SessionToolGroup,
  showSessionTools,
  turnTokenUsageSchema,
  workerToolDefinitions,
} from "@maiaos/protocol";
import { Option, Predicate } from "effect";
import * as Schema from "effect/Schema";

import { readLatestAggregateEvent } from "../../../events/index.js";
import { sessionParentSql } from "../parent-link/index.js";

type Row = Record<string, unknown>;
type Seg = SessionContextBreakdown["segments"][number];
type Pair = readonly [Seg["kind"], number];
const KINDS = ["system", "tools", "messages", "tool_outputs"] as const;
const GROUPS: ReadonlySet<string> = new Set(SESSION_TOOL_GROUP_IDS);
const isGroup = (v: unknown): v is SessionToolGroup =>
  typeof v === "string" && GROUPS.has(v);
const isRec = Predicate.isObject;
const dec = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const text = (v: unknown) => (typeof v === "string" ? v : "");
const seq = (v: unknown) => (typeof v === "bigint" ? v : undefined);
const json = (v: unknown) => Option.getOrUndefined(dec(text(v)));
const utf8 = (v: unknown) => Buffer.byteLength(text(v), "utf8");
const diff = (a: unknown, b: unknown) => Boolean(text(a) && text(b) && a !== b);
const qBig = (db: DatabaseSync, sql: string) => {
  const st = db.prepare(sql);
  st.setReadBigInts(true);
  return st;
};
const SQL = {
  att: "SELECT media_type AS m, byte_length AS b FROM session_turn_attachments WHERE session_id = ? AND byte_length > 0 AND turn_id IN (SELECT value FROM json_each(?))",
  meta: `SELECT w.project_id AS projectId, ${sessionParentSql} AS parentId, a.command_id AS actId, a.runtime_thread_id AS threadId, b.executor, COALESCE(b.executor, sessions.runtime) AS harness, COALESCE(sessions.executor_model, b.model) AS model, (SELECT json_extract(r.spec_json, '$.instruction') FROM session_agents sa JOIN agent_revisions r ON r.agent_id = sa.agent_id AND r.revision = sa.agent_revision WHERE sa.session_id = sessions.session_id) AS agentInstr, (SELECT text FROM project_instructions WHERE project_id = w.project_id) AS projInstr, (SELECT tools_json FROM session_tool_selections WHERE session_id = sessions.session_id) AS toolsJson FROM sessions JOIN workspaces w ON w.workspace_id = sessions.workspace_id LEFT JOIN session_runtime_activations a ON a.session_id = sessions.session_id LEFT JOIN session_current_binding b ON b.session_id = sessions.session_id WHERE sessions.session_id = ?`,
  stream:
    "SELECT turn_id AS id, record_json AS j FROM session_stream_records INDEXED BY session_stream_records_turns WHERE record_type = 'item.completed' AND session_id = ? AND turn_id IN (SELECT value FROM json_each(?)) ORDER BY sequence DESC LIMIT 512",
  turns:
    "SELECT sequence, turn_id AS id, state, input_text AS inputText, response_text AS responseText, token_usage_json AS usageJson, activation_command_id AS actId, runtime_thread_id AS threadId, harness, model, requested_model AS reqModel FROM session_turns WHERE session_id = ? ORDER BY sequence DESC LIMIT 64",
};

const itemBytes = (r: unknown): readonly ["a" | "t", number] | undefined => {
  if (!isRec(r) || r.type !== "item.completed" || !isRec(r.item)) return;
  const it = r.item;
  if (it.kind === "message")
    return it.role === "assistant" ? ["a", utf8(it.text)] : undefined;
  if (it.kind === "tool_call")
    return ["t", utf8(it.name) + utf8(it.arguments) + utf8(it.output)];
  if (it.kind === "command") return ["t", utf8(it.command) + utf8(it.output)];
  if (it.kind === "file_change" && Array.isArray(it.changes)) {
    const add = (s: number, c: unknown) =>
      isRec(c) ? s + utf8(c.path) + utf8(c.diff) : s;
    return ["t", it.changes.reduce<number>(add, 0)];
  }
  return it.kind === "html" &&
    it.file === undefined &&
    typeof it.html === "string"
    ? ["t", utf8(it.html)]
    : undefined;
};

const scalePairs = (list: readonly Pair[], raw: number, rep: number) => {
  const rows = list.map(([k, t], n) => {
    const v = (t * rep) / raw;
    return [k, Math.floor(v), v % 1, n] as const;
  });
  const rem = rep - rows.reduce((s, r) => s + r[1], 0);
  const top = rows.toSorted((a, b) => b[2] - a[2] || a[3] - b[3]).slice(0, rem);
  const bump = new Set(top.map((r) => r[0]));
  return rows.flatMap(([k, f]): Pair[] => {
    const t = f + Number(bump.has(k));
    return t > 0 ? [[k, t]] : [];
  });
};

const mkSeg = (
  [kind, tokens]: Pair,
  denom: number,
  basis: Seg["basis"] = "estimated",
): Seg => ({
  basis,
  kind,
  percent: Math.round((tokens / denom) * 1000) / 10,
  tokens,
});

type ReconcileInput = {
  readonly categories: Readonly<
    Record<"messages" | "system" | "toolOutputs" | "tools", number>
  >;
  readonly compacted: boolean;
  readonly reportedTokens?: number | undefined;
  readonly windowTokens?: number | undefined;
};

/** Reconciles observed category token estimates against optional provider totals without hiding mismatch. */
export const reconcileContextBreakdown = (
  x: ReconcileInput,
): SessionContextBreakdown | undefined => {
  const c = x.categories;
  const rep = x.reportedTokens;
  const win = (x.windowTokens ?? 0) >= 1 ? x.windowTokens : undefined;
  const vals = [c.system, c.tools, c.messages, c.toolOutputs];
  const active = KINDS.flatMap((k, n): Pair[] =>
    vals[n] ? [[k, vals[n]]] : [],
  );
  const raw = active.reduce((s, [, t]) => s + t, 0);
  if (rep === undefined && raw === 0) return;
  const denom = Math.max(rep === undefined ? raw : (win ?? rep), 1);
  const over = rep !== undefined && raw > rep;
  const pairs = over ? scalePairs(active, raw, rep) : active;
  const segs = pairs.map((p) => mkSeg(p, denom));
  const rest = over ? 0 : (rep ?? raw) - raw;
  const basis = raw === 0 || rep === 0 ? "measured" : "estimated";
  if (rep !== undefined && (rest > 0 || segs.length === 0))
    segs.push(mkSeg(["other", rest], denom, basis));
  return {
    basis: rep === undefined ? "estimated" : "reported",
    ...(x.compacted ? { compacted: true as const } : {}),
    ...(over ? { overestimated: true as const } : {}),
    segments: segs,
    totalTokens: rep ?? raw,
    ...(rep !== undefined && win !== undefined ? { windowTokens: win } : {}),
  };
};

const compactedSeqOf = (db: DatabaseSync, id: string) => {
  const event = readLatestAggregateEvent(db, {
    aggregateId: id,
    aggregateType: "session",
    eventType: "turn.compacted",
    tailLimit: 128,
  });
  const payload = json(event?.payloadJson);
  if (!isRec(payload) || typeof payload.turnId !== "string") return;
  const row = qBig(
    db,
    "SELECT sequence FROM session_turns WHERE turn_id = ? AND session_id = ?",
  ).get(payload.turnId, id);
  return isRec(row) ? seq(row.sequence) : undefined;
};

const streamBytes = (
  db: DatabaseSync,
  id: string,
  options: { readonly ids: string; readonly skipAsst?: string | undefined },
) => {
  const asstIds = new Set<string>();
  let [asst, tool, seen] = [0, 0, 0];
  let skippedFinal = false;
  db.prepare(SQL.stream)
    .all(id, options.ids)
    .every((r) => {
      seen += utf8(r.j);
      if (seen > 2 * 1024 * 1024) return false;
      const g = itemBytes(json(r.j));
      if (g?.[0] === "a") {
        const turnId = text(r.id);
        if (turnId !== "") asstIds.add(turnId);
        const isFinal = !skippedFinal && options.skipAsst === turnId;
        if (isFinal) skippedFinal = true;
        else asst += g[1];
      } else if (g?.[0] === "t") tool += g[1];
      return true;
    });
  return { asst, asstIds, tool };
};

const turnBytes = (
  db: DatabaseSync,
  id: string,
  options: {
    readonly skipAsst?: string | undefined;
    readonly turns: readonly Row[];
  },
) => {
  const ids = JSON.stringify(options.turns.map((t) => text(t.id)));
  const { asst, asstIds, tool } = streamBytes(db, id, {
    ids,
    skipAsst: options.skipAsst,
  });
  const att = db
    .prepare(SQL.att)
    .all(id, ids)
    .reduce(
      (s, r) => (isTextTurnAttachment(text(r.m)) ? s + Number(r.b) : s),
      0,
    );
  const body = options.turns.reduce((s, t) => {
    const turnId = text(t.id);
    const skipReply = asstIds.has(turnId) || options.skipAsst === turnId;
    return s + utf8(t.inputText) + (skipReply ? 0 : utf8(t.responseText));
  }, 0);
  return { messageBytes: body + asst + att, toolBytes: tool };
};

const toolsBytes = (m: Row): number => {
  if (typeof m.executor !== "string" && typeof m.toolsJson !== "string")
    return 0;
  const raw = json(m.toolsJson);
  const chosen = Array.isArray(raw) ? raw.filter(isGroup) : undefined;
  const role = typeof m.parentId === "string" ? "worker" : "orchestrator";
  const shown = new Set(
    showSessionTools({
      canCreateChild: false,
      children: 0,
      ...(chosen ? { chosen } : {}),
      liveChildren: 0,
      manager: role === "orchestrator",
      project: utf8(m.projectId) > 0,
      relists: m.executor === EXECUTOR_IDS.claudeCode,
      role,
    }).tools,
  );
  return workerToolDefinitions(role).reduce(
    (s, d) =>
      shown.has(d.name)
        ? s + utf8(JSON.stringify([d.name, d.description, d.inputSchema]))
        : s,
    0,
  );
};

const modelStale = (m: Row, latest: Row) => {
  const want = text(m.model);
  const got = [text(latest.model), text(latest.reqModel)].filter(Boolean);
  return want !== "" && got.length > 0 && !got.includes(want);
};

const isStale = (m: Row, latest: Row, cSeq?: bigint) =>
  (cSeq !== undefined && (seq(latest.sequence) ?? 0n) <= cSeq) ||
  diff(m.harness, latest.harness) ||
  modelStale(m, latest) ||
  (diff(m.actId, latest.actId) &&
    (text(m.threadId) === "" || latest.threadId !== m.threadId));

const isSettled = (t: Row) =>
  t.state !== "queued" &&
  (t.state === "completed" || t.usageJson !== null || t.responseText !== null);

const inRange = (t: Row, head: bigint, cSeq?: bigint) => {
  const n = seq(t.sequence);
  return n !== undefined && n <= head && (cSeq === undefined || n > cSeq);
};

const usageOf = (raw: unknown) => {
  const parsed = turnTokenUsageSchema.safeParse(json(raw));
  return parsed.success ? parsed.data : undefined;
};

/** Bounded, indexed context-window breakdown aligned to the latest settled turn. */
export const readSessionContextBreakdown = (
  db: DatabaseSync,
  sessionId: string,
): SessionContextBreakdown | undefined => {
  const m = db.prepare(SQL.meta).get(sessionId);
  if (!isRec(m)) return;
  const ran = qBig(db, SQL.turns).all(sessionId).filter(isSettled);
  const [latest] = ran;
  const head = seq(latest?.sequence);
  if (!latest || head === undefined) return;
  const cSeq = compactedSeqOf(db, sessionId);
  if (isStale(m, latest, cSeq)) return;
  const u = usageOf(latest.usageJson);
  const { messageBytes, toolBytes } = turnBytes(db, sessionId, {
    skipAsst: u?.contextTokens === undefined ? undefined : text(latest.id),
    turns: ran.filter((t) => inRange(t, head, cSeq)),
  });
  return reconcileContextBreakdown({
    categories: {
      messages: Math.ceil(messageBytes / 4),
      system: Math.ceil((utf8(m.agentInstr) + utf8(m.projInstr)) / 4),
      toolOutputs: Math.ceil(toolBytes / 4),
      tools: Math.ceil(toolsBytes(m) / 4),
    },
    compacted: cSeq !== undefined,
    reportedTokens: u?.contextTokens,
    windowTokens: u?.contextWindow,
  });
};
