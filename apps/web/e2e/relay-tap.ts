/**
 * TEST INFRASTRUCTURE. Transparent loopback proxy in front of a test Node that
 * parses paired `/api/v1/observations` WebSocket frames and verifies
 * renderer-acknowledged live-lane `session.attach` delivery for each seeded
 * turn, while stripping `x-maia-relay-ack` before forwarding to the Node.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { connect as tcpConnect } from "node:net";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

import { NODE_API_HTTP_OPERATION_IDS } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/sdk";

import { authorizeCodex } from "./codex.ts";
import { CODEX_DRIVER_SOURCE } from "./codex-driver.ts";
import type { TestNode } from "./node.ts";
import { nodeRunLogName, startNode } from "./node.ts";
import { RUN_LOG_DIRECTORY } from "./run-log.ts";
import { createRepository } from "./seed.ts";
import { sessionWhen } from "./seed-sessions.ts";

const ACK_HEX = /^[0-9a-f]{8}$/u;
const TURN_REPLY_PREFIX = "Heard: Live turn check #";

/** An answer this slow or slower counts as slow: well under the page's 30 s write deadline. */
const SLOW_ANSWER_MILLIS = 5000;

const UTF8 = new TextEncoder();

/** FNV-1a 32-bit hex digest matching `apps/web/src/host/message-bridge.ts`. */
export const relayFrameDigest = (text: string): string =>
  (
    UTF8.encode(text).reduce(
      (hash, byte) => Math.imul(hash ^ byte, 16_777_619),
      2_166_136_261,
    ) >>> 0
  )
    .toString(16)
    .padStart(8, "0");

export type RelayTapStats = {
  readonly ackedDigests: Set<string>;
  readonly ackedTurns: Set<number>;
  attach: number;
  /** Each answer but a 200, as `operation/status/error code`, with its count. */
  readonly failures: Map<string, number>;
  readonly httpStatuses: Map<number, number>;
  observe: number;
  /** The requests still waiting for the Node's answer, by what each sent. */
  readonly open: Set<() => string>;
  /** Each answer that took `slowMillis` or longer, as `operation/status`, with its count. */
  readonly slow: Map<string, number>;
  readonly slowMillis: number;
  readonly turnDigests: Map<number, Set<string>>;
  upgrades: number;
};

export type RelayTap = {
  readonly close: () => Promise<void>;
  readonly origin: string;
  readonly stats: RelayTapStats;
};

export type RelayVerification = {
  readonly missingTurns: readonly number[];
  readonly ok: boolean;
  readonly summary: string;
};

const reconcileTurns = (stats: RelayTapStats) => {
  stats.turnDigests.forEach((digests, turn) => {
    digests.forEach((digest) => {
      if (stats.ackedDigests.has(digest)) stats.ackedTurns.add(turn);
    });
  });
};

const noteTurnFrame = (
  stats: RelayTapStats,
  text: string,
  replyPrefix: string,
) => {
  const escaped = replyPrefix.replaceAll(
    /[.*+?^${}()|[\]\\]/gu,
    String.raw`\$&`,
  );
  const pattern = new RegExp(`${escaped}(\\d+)`, "gu");
  const digest = relayFrameDigest(text);
  [...text.matchAll(pattern)].forEach((match) => {
    const turn = Number(match[1]);
    if (!Number.isInteger(turn) || turn < 1) return;
    const set = stats.turnDigests.get(turn) ?? new Set<string>();
    set.add(digest);
    stats.turnDigests.set(turn, set);
  });
  reconcileTurns(stats);
};

const recordAcks = (
  stats: RelayTapStats,
  header: string | string[] | undefined,
) => {
  if (header === undefined) return;
  const raw = Array.isArray(header) ? header.join(",") : header;
  raw.split(",").forEach((part) => {
    const token = part.trim();
    if (ACK_HEX.test(token)) stats.ackedDigests.add(token);
  });
  reconcileTurns(stats);
};

/** Rewrites the Host header to the upstream Node origin on raw upgrade headers. */
const forwardedHeaders = (rawHeaders: readonly string[], host: string) =>
  rawHeaders
    .flatMap((value, index, all) =>
      index % 2 === 0
        ? [
            `${value}: ${value.toLowerCase() === "host" ? host : (all[index + 1] ?? "")}`,
          ]
        : [],
    )
    .join("\r\n");

type FrameState = {
  buffer: Buffer;
  message: Buffer;
  stage: "done" | "frames" | "handshake";
  synchronized: boolean;
};

const inspectJsonFrame = (
  stats: RelayTapStats,
  state: FrameState,
  frame: { readonly replyPrefix: string; readonly text: string },
) => {
  try {
    const parsed = JSON.parse(frame.text) as {
      kind?: unknown;
      operationId?: unknown;
    };
    if (
      parsed.operationId === "observe.events" &&
      (parsed.kind === "snapshot" || parsed.kind === "event")
    )
      stats.observe += 1;
    if (parsed.operationId !== "session.attach") return;
    if (
      parsed.kind === "attached" ||
      parsed.kind === "records" ||
      parsed.kind === "synchronized"
    )
      stats.attach += 1;
    if (parsed.kind === "synchronized") state.synchronized = true;
    else if (parsed.kind === "records" && state.synchronized)
      noteTurnFrame(stats, frame.text, frame.replyPrefix);
  } catch {
    /* ignore non-JSON frames */
  }
};

const frameSizeOf = (buffer: Buffer, length7: number) => {
  if (length7 < 126) return { offset: 2, size: length7 };
  if (length7 === 126)
    return buffer.length < 4
      ? undefined
      : { offset: 4, size: buffer.readUInt16BE(2) };
  return buffer.length < 10
    ? undefined
    : { offset: 10, size: Number(buffer.readBigUInt64BE(2)) };
};

const parseNextFrame = (buffer: Buffer) => {
  if (buffer.length < 2) return;
  const first = buffer[0] ?? 0;
  const header = frameSizeOf(buffer, (buffer[1] ?? 0) & 127);
  if (header === undefined || buffer.length < header.offset + header.size)
    return;
  return {
    fin: (first & 128) !== 0,
    opcode: first & 15,
    payload: buffer.subarray(header.offset, header.offset + header.size),
    rest: buffer.subarray(header.offset + header.size),
  };
};

const drainFrames = (
  stats: RelayTapStats,
  state: FrameState,
  replyPrefix: string,
) => {
  const next = parseNextFrame(state.buffer);
  if (next === undefined) return;
  state.buffer = next.rest;
  if (next.opcode === 1) state.message = next.payload;
  else if (next.opcode === 0)
    state.message = Buffer.concat([state.message, next.payload]);
  if (next.fin && state.message.length > 0) {
    inspectJsonFrame(stats, state, {
      replyPrefix,
      text: state.message.toString("utf8"),
    });
    state.message = Buffer.alloc(0);
  }
  drainFrames(stats, state, replyPrefix);
};

const advanceHandshake = (stats: RelayTapStats, state: FrameState) => {
  const end = state.buffer.indexOf("\r\n\r\n");
  if (end === -1) return false;
  const head = state.buffer.subarray(0, end).toString("latin1");
  if (!head.startsWith("HTTP/1.1 101")) {
    state.stage = "done";
    return false;
  }
  stats.upgrades += 1;
  state.stage = "frames";
  state.buffer = state.buffer.subarray(end + 4);
  return true;
};

/** Parses unmasked server-to-client RFC 6455 frames after a 101 upgrade. */
const createFrameScanner = (
  paired: boolean,
  stats: RelayTapStats,
  replyPrefix: string,
) => {
  const state: FrameState = {
    buffer: Buffer.alloc(0),
    message: Buffer.alloc(0),
    stage: paired ? "handshake" : "done",
    synchronized: false,
  };
  return (chunk: Buffer) => {
    if (state.stage === "done") return;
    state.buffer = Buffer.concat([state.buffer, chunk]);
    if (state.stage === "handshake" && !advanceHandshake(stats, state)) return;
    drainFrames(stats, state, replyPrefix);
  };
};

type HttpContext = {
  readonly incoming: IncomingMessage;
  readonly response: ServerResponse;
};

/** The most of a body the tap keeps to name an operation or an error. */
const NAMING_BYTES = 65_536;

/** Keeps the first `NAMING_BYTES` of what `stream` carries, beside its pipe. */
const keepHead = (stream: NodeJS.ReadableStream) => {
  const chunks: Buffer[] = [];
  let kept = 0;
  stream.on("data", (chunk: Buffer) => {
    if (kept >= NAMING_BYTES) return;
    chunks.push(chunk);
    kept += chunk.length;
  });
  return () => Buffer.concat(chunks).subarray(0, NAMING_BYTES).toString("utf8");
};

/** The operations the protocol registry exposes over HTTP; the tap prints no other name. */
const OPERATIONS: ReadonlySet<string> = new Set(NODE_API_HTTP_OPERATION_IDS);

/** The registry operation an envelope's payload names, or "?"; never any other field. */
const operationOf = (body: string) => {
  try {
    const envelope: unknown = JSON.parse(body);
    const payload: unknown =
      typeof envelope === "object" && envelope !== null
        ? Reflect.get(envelope, "payload")
        : undefined;
    const method: unknown =
      typeof payload === "object" && payload !== null
        ? Reflect.get(payload, "method")
        : undefined;
    return typeof method === "string" && OPERATIONS.has(method) ? method : "?";
  } catch {
    return "?";
  }
};

/**
 * The Node error codes that say why a relayed request failed. The tap prints
 * no other code: any other value, even a valid one, prints "?".
 */
const DIAGNOSTIC_CODES: ReadonlySet<string> = new Set([
  "authentication_failed",
  "command_not_implemented",
  "deadline_exceeded",
  "internal_error",
  "mailbox_saturated",
  "outcome_unknown",
  "resource_not_found",
  "saturated",
  "transport_failed",
  "turn_queue_full",
]);

/**
 * The start of a cut-off error answer. The Node writes `payload` with
 * `error` first and `code` first in the error (`localNodeErrorResponse`), so the
 * envelope's own code is the first `"payload":{"error":{"code":` in the body.
 */
const CUT_OFF_ERROR_CODE = /"payload":\{"error":\{"code":"([a-z_]{1,64})"/u;

const codeOfEnvelope = (envelope: unknown): unknown => {
  const payload: unknown =
    typeof envelope === "object" && envelope !== null
      ? Reflect.get(envelope, "payload")
      : undefined;
  const error: unknown =
    typeof payload === "object" && payload !== null
      ? Reflect.get(payload, "error")
      : undefined;
  return typeof error === "object" && error !== null
    ? Reflect.get(error, "code")
    : undefined;
};

const parsedCodeOf = (body: string): unknown => {
  try {
    return codeOfEnvelope(JSON.parse(body));
  } catch {
    return CUT_OFF_ERROR_CODE.exec(body)?.[1];
  }
};

/**
 * The envelope's own `payload.error.code` if a known diagnostic
 * code, or "?". A code anywhere else in the body, such as under `details`,
 * never counts. An answer cut off after its code still names it.
 */
const errorCodeOf = (body: string) => {
  const code = parsedCodeOf(body);
  return typeof code === "string" && DIAGNOSTIC_CODES.has(code) ? code : "?";
};

const bump = (counts: Map<string, number>, key: string) => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

const noteFailure = (stats: RelayTapStats, key: string) => {
  bump(stats.failures, key);
};

/**
 * Holds a request open until the Node's answer closes, whole or cut off, or
 * the client gives up first, and notes a slow one by its operation and
 * status, or "aborted" when it closed before any answer. Returns the
 * settle step for the Node's answer.
 */
const trackAnswer = (
  stats: RelayTapStats,
  sent: () => string,
  response: ServerResponse,
) => {
  const since = Date.now();
  stats.open.add(sent);
  const settle = () => {
    if (!stats.open.delete(sent)) return;
    if (Date.now() - since < stats.slowMillis) return;
    const status = response.headersSent
      ? String(response.statusCode)
      : "aborted";
    bump(stats.slow, `${operationOf(sent())}/${status}`);
  };
  response.once("close", settle);
  return settle;
};

/** Notes an answer that is not a 200 by its operation, status and error code once it ends. */
const watchFailure = (
  stats: RelayTapStats,
  sent: () => string,
  reply: IncomingMessage,
) => {
  const status = reply.statusCode ?? 502;
  if (status === 200) return;
  const answered = keepHead(reply);
  // "close" also fires for an answer cut off before its end.
  reply.once("close", () => {
    noteFailure(
      stats,
      `${operationOf(sent())}/${String(status)}/${errorCodeOf(answered())}`,
    );
  });
};

/** Answers 502 for a Node the tap cannot reach, and notes it. */
const answerUnreachable = (
  stats: RelayTapStats,
  sent: () => string,
  response: ServerResponse,
) => {
  stats.httpStatuses.set(502, (stats.httpStatuses.get(502) ?? 0) + 1);
  noteFailure(stats, `${operationOf(sent())}/502/upstream_unreachable`);
  if (!response.headersSent) response.writeHead(502);
  response.end();
};

const forwardHttp = (
  target: URL,
  stats: RelayTapStats,
  { incoming, response }: HttpContext,
) => {
  const { ["x-maia-relay-ack"]: ackHeader, ...restHeaders } = incoming.headers;
  recordAcks(stats, ackHeader);
  const sent = keepHead(incoming);
  const settle = trackAnswer(stats, sent, response);
  const options = {
    headers: { ...restHeaders, host: target.host },
    host: target.hostname,
    method: incoming.method,
    path: incoming.url,
    port: target.port,
  };
  const upstream = httpRequest(options, (reply) => {
    const status = reply.statusCode ?? 502;
    stats.httpStatuses.set(status, (stats.httpStatuses.get(status) ?? 0) + 1);
    watchFailure(stats, sent, reply);
    reply.once("close", settle);
    const headers = { ...reply.headers, ["x-maia-relay-tap"]: "1" };
    response.writeHead(status, headers);
    reply.pipe(response);
  });
  upstream.on("error", () => {
    answerUnreachable(stats, sent, response);
  });
  incoming.pipe(upstream);
};

type UpgradeContext = {
  readonly head: Buffer;
  readonly incoming: IncomingMessage;
  readonly replyPrefix: string;
  readonly socket: Duplex;
};

const forwardUpgrade = (
  target: URL,
  stats: RelayTapStats,
  { head, incoming, replyPrefix, socket }: UpgradeContext,
) => {
  const paired =
    incoming.url === "/api/v1/observations" &&
    /^Maia-Pairing\s+\S+/u.test(incoming.headers.authorization ?? "");
  const upstream = tcpConnect(Number(target.port), target.hostname);
  const headers = forwardedHeaders(incoming.rawHeaders, target.host);
  upstream.write(
    `${incoming.method ?? "GET"} ${incoming.url ?? "/"} HTTP/1.1\r\n${headers}\r\n\r\n`,
  );
  if (head.length > 0) upstream.write(head);
  upstream.on("data", createFrameScanner(paired, stats, replyPrefix));
  upstream.pipe(socket).on("error", () => {
    upstream.destroy();
  });
  socket.pipe(upstream).on("error", () => {
    socket.destroy();
  });
};

/** `key:count` pairs in key order. */
const countsOf = (counts: ReadonlyMap<string, number>) =>
  [...counts.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([key, count]) => `${key}:${String(count)}`)
    .join(",");

/** Verifies upgrades, observe/attach frames, and per-turn renderer acknowledgements. */
/** How long the per-minute node.status probe waits before it counts as a timeout. */
const PROBE_TIMEOUT_MILLIS = 30_000;

/**
 * One count of node.status's `processResources`, or `?` when the answer
 * holds no count there.
 */
const resourceCount = (
  answer: unknown,
  key: "cleanupUnknownTrees" | "fencedTrees",
) => {
  const resources = (
    answer as null | { processResources?: Record<string, unknown> }
  )?.processResources;
  const count = resources?.[key];
  return Number.isSafeInteger(count) && Number(count) >= 0
    ? String(count)
    : "?";
};

/**
 * The host's one-minute load per CPU, how long the Node took to answer one
 * node.status, and that answer's fenced and cleanup-unknown process trees,
 * as fixed numbers: `host=[load/cpu:0.85 status:12ms fenced:0
 * cleanup_unknown:0]`. A tree whose end the Node cannot prove fences the
 * approval it ran under. `status:failed:5003ms` (the SDK gives up on
 * node.status after 5 s) and `status:timeout` print `?` counts. It never
 * rejects, even when `status` throws. The probe goes to the Node directly,
 * not through the tap, so the relay's counts never include it.
 */
export const hostReading = async (
  status: (options: { readonly messageId: string }) => Promise<unknown>,
  messageId: string,
  timeoutMillis = PROBE_TIMEOUT_MILLIS,
) => {
  const load = (loadavg()[0] ?? 0) / availableParallelism();
  const started = performance.now();
  const elapsed = () => `${String(Math.round(performance.now() - started))}ms`;
  const unknown = "fenced:? cleanup_unknown:?";
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      resolve(`timeout ${unknown}`);
    }, timeoutMillis).unref();
  });
  const answered = Promise.resolve()
    .then(() => status({ messageId }))
    .then(
      (answer) =>
        `${elapsed()} fenced:${resourceCount(answer, "fencedTrees")} cleanup_unknown:${resourceCount(answer, "cleanupUnknownTrees")}`,
      () => `failed:${elapsed()} ${unknown}`,
    );
  try {
    const probe = await Promise.race([answered, timedOut]);
    return `host=[load/cpu:${load.toFixed(2)} status:${probe}]`;
  } finally {
    clearTimeout(timer);
  }
};

export const verifySeededRelay = (
  stats: RelayTapStats,
  expectedTurns: number,
): RelayVerification => {
  const expected = Array.from(
    { length: Math.max(0, expectedTurns) },
    (_, index) => index + 1,
  );
  const missingTurns = expected.filter((turn) => !stats.ackedTurns.has(turn));
  const acked = [...stats.ackedTurns].toSorted((left, right) => left - right);
  const ok =
    stats.upgrades > 0 &&
    stats.observe > 0 &&
    stats.attach > 0 &&
    missingTurns.length === 0;
  const http = [...stats.httpStatuses.entries()]
    .toSorted(([left], [right]) => left - right)
    .map(([status, count]) => `${String(status)}:${String(count)}`)
    .join(",");
  const unanswered = new Map<string, number>();
  stats.open.forEach((sent) => {
    bump(unanswered, operationOf(sent()));
  });
  const summary = `http=[${http}] failures=[${countsOf(stats.failures)}] slow=[${countsOf(stats.slow)}] unanswered=[${countsOf(unanswered)}] upgrades=${String(stats.upgrades)} observe=${String(stats.observe)} attach=${String(stats.attach)} ackedTurns=[${acked.join(",")}] missingTurns=[${missingTurns.join(",")}]`;
  return { missingTurns, ok, summary };
};

const emptyStats = (slowMillis: number): RelayTapStats => ({
  ackedDigests: new Set(),
  ackedTurns: new Set(),
  attach: 0,
  failures: new Map(),
  httpStatuses: new Map(),
  observe: 0,
  open: new Set(),
  slow: new Map(),
  slowMillis,
  turnDigests: new Map(),
  upgrades: 0,
});

const closeServer = (server: ReturnType<typeof createServer>) => {
  server.closeAllConnections();
  return new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
};

/** Starts a loopback relay tap forwarding HTTP and WebSocket upgrades to `origin`. */
export const startRelayTap = async (
  origin: string,
  replyPrefix = TURN_REPLY_PREFIX,
  slowMillis = SLOW_ANSWER_MILLIS,
): Promise<RelayTap> => {
  const target = new URL(origin);
  const stats = emptyStats(slowMillis);
  const server = createServer((incoming, response) => {
    forwardHttp(target, stats, { incoming, response });
  });
  server.on("upgrade", (incoming, socket, head) => {
    forwardUpgrade(target, stats, { head, incoming, replyPrefix, socket });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    close: () => closeServer(server),
    origin: `http://127.0.0.1:${String(port)}`,
    stats,
  };
};

const maestroRequest = (id: string) => ({ messageId: `req_maestro_${id}` });

const seedWorkspace = async (node: TestNode) => {
  const rootPath = await createRepository(node.root, "mobile");
  const { project } = await node.client.registerProject(
    { commandId: "cmd_proj", expectedRevision: "0", name: "Mobile", rootPath },
    maestroRequest("proj"),
  );
  await authorizeCodex(node.client, [project.id]);
  const listed = await node.client.listWorkspaces(
    { limit: 1, projectId: project.id },
    maestroRequest("ws"),
  );
  const [workspace] = listed.items;
  if (workspace === undefined)
    throw new Error("Seeded Project has no Workspace.");
  return workspace.id;
};

const seedMobileSession = async (node: TestNode, title: string) => {
  const workspaceId = await seedWorkspace(node);
  const { session } = await node.client.createSession(
    {
      commandId: "cmd_mobile_session",
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId,
    },
    maestroRequest("session"),
  );
  await node.client.startSession(
    {
      commandId: "cmd_mobile_start",
      expectedRevision: session.revision,
      sessionId: session.id,
    },
    maestroRequest("start"),
  );
  await sessionWhen(
    { client: node.client, id: session.id, key: "mobile" },
    ({ state }) => state === "running",
  );
};

const CLEANUP_UNKNOWN = "maia.node.process_resource_cleanup_unknown";
const SETTLEMENT_FAILED =
  "maia.node.process_resource_authorization_settlement_failed";

type FenceRecord = {
  readonly event: string;
  readonly phase: unknown;
  readonly treeId: unknown;
};

/**
 * The event, phase and tree of one whole Node log record, the JSON after
 * its timestamp, or undefined for any other line, including a record cut
 * off before its end.
 */
const fenceRecordOf = (line: string): FenceRecord | undefined => {
  if (!line.includes(CLEANUP_UNKNOWN) && !line.includes(SETTLEMENT_FAILED))
    return undefined;
  try {
    const record: unknown = JSON.parse(line.slice(line.indexOf("{")));
    const message: unknown =
      typeof record === "object" && record !== null
        ? Reflect.get(record, "message")
        : undefined;
    if (!Array.isArray(message)) return undefined;
    const [event, fields]: unknown[] = message;
    if (typeof event !== "string" || typeof fields !== "object" || !fields)
      return undefined;
    return {
      event,
      phase: Reflect.get(fields, "phase"),
      treeId: Reflect.get(fields, "treeId"),
    };
  } catch {
    return undefined;
  }
};

/**
 * Why the Node first fenced a process tree, from its own log, as a fixed
 * word: `none`, `settlement_failed` (the tree ended cleanly but recording
 * its permit failed, `tree_settled_clean`, for that same tree) or
 * `host_cleanup_unresolved` (any other first cleanup-unknown record, such
 * as the host failing to prove the tree ended). Either fences the approval
 * the tree ran under. It reads whole records, no partial one, and returns
 * nothing else of the log.
 */
export const fenceCause = (log: string) => {
  const records = log.split("\n").map(fenceRecordOf);
  const first = records.findIndex(
    (record) => record?.event === CLEANUP_UNKNOWN,
  );
  if (first === -1) return "none";
  const tree = records[first]?.treeId;
  return typeof tree === "string" &&
    records
      .slice(0, first)
      .some(
        (record) =>
          record?.event === SETTLEMENT_FAILED &&
          record.phase === "tree_settled_clean" &&
          record.treeId === tree,
      )
    ? "settlement_failed"
    : "host_cleanup_unresolved";
};

/** `fenceCause` of the Node under `root`, or `?` while its log is unreadable. */
export const fenceCauseOf = (root: string) =>
  readFile(join(RUN_LOG_DIRECTORY, nodeRunLogName(root)), "utf8")
    .then(fenceCause)
    .catch(() => "?");

/** Starts a seeded loopback test Node, creates a running stand-in Codex Session, and mints an operator pairing code. */
/**
 * Calls `onExit` once `exited` resolves. A watch that throws or rejects, and
 * an `onExit` that throws, end with no text and never reach the caller.
 */
export const watchExit = (
  exited: () => Promise<void>,
  onExit: () => void,
): Promise<unknown> =>
  Promise.resolve().then(exited).then(onExit).catch(Boolean);

/**
 * `work`, or its failure after `stop` has run, so a seeding that fails part
 * way, such as on a signal, stops what it had started. A failing `stop`
 * leaves the first failure standing.
 */
export const orStop = <T>(
  work: Promise<T>,
  stop: () => Promise<unknown>,
): Promise<T> =>
  work.catch((error: unknown) =>
    stop()
      .catch(Boolean)
      .then(() => {
        throw error;
      }),
  );

const mintPairingCode = async (node: TestNode, title: string) => {
  await seedMobileSession(node, title);
  const { method: _method, ...confirm } = await node.client.previewPairing(
    { change: { kind: "create", role: "operator" }, commandId: "cmd_pair" },
    maestroRequest("pair_preview"),
  );
  const { code } = await node.client.confirmPairing(
    confirm,
    maestroRequest("pair"),
  );
  if (code === undefined)
    throw new Error("Seeded Node minted no pairing code.");
  return code;
};

export const startSeededMobileNode = async (title: string) => {
  const node: TestNode = await startNode("https://127.0.0.1:4380", {
    codexDriver: CODEX_DRIVER_SOURCE,
    nodeSettings: ["compile_cache = false", "headroom_enabled = false"],
  });
  const tap = await orStop(startRelayTap(node.origin), () => node.stop());
  const code = await orStop(mintPairingCode(node, title), () =>
    Promise.all([tap.close(), node.stop()]),
  );
  return { code, node, tap };
};

export const SEEDED_MAESTRO_ENV = {
  ["MAIA_EXPECT_REPLY"]: "Heard: Live turn check",
  ["MAIA_SEND_TEXT"]: "Live turn check",
  ["MAIA_SESSION_TITLE"]: "Mobile stream check",
} as const;

export const BOOT_MAESTRO_ENV = {
  ["MAIA_NODE_URL"]: "",
  ["MAIA_PAIR_CODE"]: "",
  ["MAIA_SKIP_BOOT"]: "0",
} as const;

export type SeededMaestroTarget = {
  readonly arguments_: readonly string[];
  readonly command: string;
  readonly custom: boolean;
  readonly expectedTurns: number;
  readonly verifyRelay: boolean;
};

/** Parses CLI arguments for `maestro-node.mjs` into either a custom `-- <cmd>` or `maestro.sh` run. */
export const parseSeededMaestroCommand = (
  argv: readonly string[],
  maestroScript: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): SeededMaestroTarget => {
  const cut = argv.indexOf("--");
  if (cut !== -1 && argv[cut + 1])
    return {
      arguments_: argv.slice(cut + 2),
      command: argv[cut + 1] ?? "",
      custom: true,
      expectedTurns: Number(environment.MAIA_REQUIRE_RELAY_TURNS ?? 0),
      verifyRelay: environment.MAIA_REQUIRE_RELAY === "1",
    };
  const [device, repeats = "3", ...extra] = argv;
  if (
    cut !== -1 ||
    (device !== "iphone" && device !== "ipad") ||
    extra.length > 0
  )
    throw new Error("usage: maestro-node.mjs iphone|ipad [repeats]");
  return {
    arguments_: [maestroScript, device, repeats],
    command: "sh",
    custom: false,
    expectedTurns: Number(repeats),
    verifyRelay: true,
  };
};

/** Spawns a seeded Maestro command and resolves with its exit code. */
export const spawnSeededCommand = (
  target: Pick<SeededMaestroTarget, "arguments_" | "command">,
  environment: NodeJS.ProcessEnv,
  onChild: (child: ChildProcess) => void,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const child = spawn(target.command, target.arguments_, {
      env: environment,
      stdio: "inherit",
    });
    onChild(child);
    child.once("error", reject);
    child.once("exit", (exitStatus) => {
      resolve(exitStatus ?? 1);
    });
  });
