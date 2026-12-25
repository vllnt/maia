/**
 * TEST INFRASTRUCTURE. Transparent loopback proxy in front of a test Node that
 * parses paired `/api/v1/observations` WebSocket frames and verifies
 * renderer-acknowledged live-lane `session.attach` delivery for each seeded
 * turn, while stripping `x-maia-relay-ack` before forwarding to the Node.
 */
import { type ChildProcess, spawn } from "node:child_process";
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { connect as tcpConnect } from "node:net";
import { performance } from "node:perf_hooks";
import type { Duplex } from "node:stream";

import { EXECUTOR_IDS } from "@maiaos/sdk";

import { authorizeCodex } from "../codex/codex.ts";
import { CODEX_DRIVER_SOURCE } from "../codex/codex-driver.ts";
import { createRepository } from "../seed/seed.ts";
import { sessionWhen } from "../seed/seed-sessions.ts";
import type { TestNode } from "../stack/node.ts";
import { startNode } from "../stack/node.ts";

import {
  lostTurnLines,
  type RelayFailure,
  relayFailureLine,
  type StreamSpan,
  type TurnEvent,
} from "./relay-report.ts";
import type { SplitLog } from "./split/relay-split.ts";
import {
  emptySplitLog,
  relaySplitLines,
  startLagSampler,
  startProbe,
  stopSplit,
  watchExchange,
} from "./split/relay-split.ts";

const ACK_HEX = /^[0-9a-f]{8}$/u;
const TURN_REPLY_PREFIX = "Heard: Live turn check #";
/** The cap on the failures and the event streams the relay remembers; a run makes far fewer. */
const REMEMBERED = 200;
const OBSERVATIONS_PATH = "/api/v1/observations";

const UTF8 = new TextEncoder();

/** FNV-1a 32-bit hex digest matching `apps/web/src/host/context/message-bridge.ts`. */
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
  /** Responses that were not 2xx and requests the Node did not answer, oldest first. */
  readonly failures: RelayFailure[];
  /** The count of `failures` a report has printed. */
  failuresPrinted: number;
  readonly httpStatuses: Map<number, number>;
  observe: number;
  /** When each turn's reply frame first crossed the relay, in epoch milliseconds. */
  readonly seenAt: Map<number, number>;
  readonly split: SplitLog;
  /** The spans in which a renderer's event stream was open. */
  readonly streams: StreamSpan[];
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
    if (!stats.seenAt.has(turn)) stats.seenAt.set(turn, Date.now());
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

/** One request through the relay: the request and when it started. */
type Exchange = {
  readonly incoming: IncomingMessage;
  readonly startedAt: number;
};

const countStatus = (stats: RelayTapStats, status: number) => {
  stats.httpStatuses.set(status, (stats.httpStatuses.get(status) ?? 0) + 1);
};

/** Remembers a response that was not a 2xx, or a request the Node did not answer. */
const noteFailure = (
  stats: RelayTapStats,
  { incoming, startedAt }: Exchange,
  outcome: string,
) => {
  if (stats.failures.length < REMEMBERED)
    stats.failures.push({
      method: incoming.method ?? "",
      ms: Date.now() - startedAt,
      outcome,
      path: incoming.url ?? "",
    });
};

/** Counts a response by its status and remembers one that was not a 2xx. */
const noteStatus = (
  stats: RelayTapStats,
  exchange: Exchange,
  status: number,
) => {
  countStatus(stats, status);
  if (status < 200 || status > 299)
    noteFailure(stats, exchange, String(status));
};

/** The client left before its body ended. */
const clientLeft = ({ complete, destroyed }: IncomingMessage) =>
  destroyed && !complete;

/** Ends the request to the Node when its client leaves mid-body, so the Node does not wait out its own clock. */
const endWhenClientLeaves = (
  incoming: IncomingMessage,
  upstream: ClientRequest,
) => {
  incoming.once("close", () => {
    if (!incoming.complete) upstream.destroy();
  });
};

/**
 * A request the Node did not answer: counted as a 502 and noted as a failure.
 * A request that ended because its client left is neither.
 */
const failUpstream = (
  stats: RelayTapStats,
  exchange: Exchange,
  {
    error,
    response,
  }: { error: NodeJS.ErrnoException; response: ServerResponse },
) => {
  if (clientLeft(exchange.incoming)) return;
  countStatus(stats, 502);
  noteFailure(stats, exchange, error.code ?? "ERROR");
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
  const options = {
    headers: { ...restHeaders, host: target.host },
    host: target.hostname,
    method: incoming.method,
    path: incoming.url,
    port: target.port,
  };
  const exchange = { incoming, startedAt: Date.now() };
  const upstream = httpRequest(options, (reply) => {
    const status = reply.statusCode ?? 502;
    noteStatus(stats, exchange, status);
    const headers = { ...reply.headers, ["x-maia-relay-tap"]: "1" };
    response.writeHead(status, headers);
    reply.pipe(response);
  });
  upstream.on("error", (error: NodeJS.ErrnoException) => {
    failUpstream(stats, exchange, { error, response });
  });
  watchExchange(stats.split, { incoming, response, upstream });
  endWhenClientLeaves(incoming, upstream);
  incoming.pipe(upstream);
};

type UpgradeContext = {
  readonly head: Buffer;
  readonly incoming: IncomingMessage;
  readonly replyPrefix: string;
  readonly socket: Duplex;
};

/** Notes when a renderer's event stream opens and when its socket closes. */
const noteStream = (
  stats: RelayTapStats,
  incoming: IncomingMessage,
  socket: Duplex,
) => {
  if (incoming.url !== OBSERVATIONS_PATH || stats.streams.length >= REMEMBERED)
    return;
  const span: { closedAt?: number; openedAt: number } = {
    openedAt: Date.now(),
  };
  stats.streams.push(span);
  socket.once("close", () => {
    span.closedAt = Date.now();
  });
};

const forwardUpgrade = (
  target: URL,
  stats: RelayTapStats,
  { head, incoming, replyPrefix, socket }: UpgradeContext,
) => {
  const paired =
    incoming.url === OBSERVATIONS_PATH &&
    /^Maia-Pairing\s+\S+/u.test(incoming.headers.authorization ?? "");
  noteStream(stats, incoming, socket);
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

/** Verifies upgrades, observe/attach frames, and per-turn renderer acknowledgements. */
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
  const summary = `http=[${http}] upgrades=${String(stats.upgrades)} observe=${String(stats.observe)} attach=${String(stats.attach)} ackedTurns=[${acked.join(",")}] missingTurns=[${missingTurns.join(",")}]`;
  return { missingTurns, ok, summary };
};

const emptyStats = (): RelayTapStats => ({
  ackedDigests: new Set(),
  ackedTurns: new Set(),
  attach: 0,
  failures: [],
  failuresPrinted: 0,
  httpStatuses: new Map(),
  observe: 0,
  seenAt: new Map(),
  split: emptySplitLog(),
  streams: [],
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
): Promise<RelayTap> => {
  const target = new URL(origin);
  const stats = emptyStats();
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
  startLagSampler(stats.split);
  return {
    close: () => {
      stopSplit(stats.split);
      return closeServer(server);
    },
    origin: `http://127.0.0.1:${String(port)}`,
    stats,
  };
};

const maestroRequest = (id: string) => ({ messageId: `req_maestro_${id}` });

/** The relay split's probe: a `node.status` read, the same path as any operation. */
const probeStatus = (node: TestNode) => {
  let sequence = 0;
  return () => {
    sequence += 1;
    return node.client.status(maestroRequest(`probe_${String(sequence)}`));
  };
};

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
  return session.id;
};

/** Starts a seeded loopback test Node, creates a running stand-in Codex Session, and mints an operator pairing code. */
export const startSeededMobileNode = async (title: string) => {
  const node: TestNode = await startNode("https://127.0.0.1:4380", {
    codexDriver: CODEX_DRIVER_SOURCE,
    nodeSettings: ["compile_cache = false", "headroom_enabled = false"],
  });
  const tap = await startRelayTap(node.origin);
  startProbe(tap.stats.split, probeStatus(node));
  const sessionId = await seedMobileSession(node, title);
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
  return { code, node, sessionId, tap };
};

/** What a report reads of a seeded Node: its relay, its Session and the Session's events. */
type ReportSource = {
  readonly node: {
    readonly client: Pick<TestNode["client"], "listSessionEvents">;
  };
  readonly sessionId: string;
  readonly tap: RelayTap;
};

/** The wait for the Node's events, and the cap on the pages of them the report reads. */
const READ_TIMEOUT_MS = 5000;
const READ_PAGES = 5;
/** A turn this young still runs; an older one the renderer never acknowledged counts as lost. */
const LOST_AFTER_MS = 60_000;
const MAX_FAILURE_LINES = 10;
/** How often a running flow prints the relay's report. */
export const HEARTBEAT_MS = 60_000;

let readSequence = 0;

const turnEventOf = (item: {
  readonly eventType: string;
  readonly payload: object;
  readonly recordedAt: string;
}): TurnEvent => {
  const { failure, reason, turnId } = item.payload as {
    failure?: { code?: string };
    reason?: string;
    turnId?: string;
  };
  return {
    eventType: item.eventType,
    payload: {
      ...(failure?.code === undefined
        ? {}
        : { failure: { code: failure.code } }),
      ...(reason === undefined ? {} : { reason }),
      turnId: turnId ?? "",
    },
    recordedAt: item.recordedAt,
  };
};

const readPages = async (
  seeded: ReportSource,
  cursor: string,
  pagesLeft: number,
): Promise<TurnEvent[]> => {
  readSequence += 1;
  const page = await seeded.node.client.listSessionEvents(
    { afterSessionCursor: cursor, limit: 32, sessionId: seeded.sessionId },
    maestroRequest(`events_${String(readSequence)}`),
  );
  const events = page.items.map(turnEventOf);
  return page.nextSessionCursor === undefined || pagesLeft <= 1
    ? events
    : [
        ...events,
        ...(await readPages(seeded, page.nextSessionCursor, pagesLeft - 1)),
      ];
};

/** The Session's events, or `false` when the Node does not answer in time or at all. */
const readTurnEvents = (seeded: ReportSource) =>
  new Promise<false | TurnEvent[]>((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, READ_TIMEOUT_MS);
    readPages(seeded, "0", READ_PAGES).then(
      (events) => {
        clearTimeout(timer);
        resolve(events);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      },
    );
  });

const newFailureLines = (stats: RelayTapStats) => {
  const fresh = stats.failures.slice(stats.failuresPrinted);
  stats.failuresPrinted = stats.failures.length;
  const lines = fresh.slice(0, MAX_FAILURE_LINES).map(relayFailureLine);
  const more = fresh.length - lines.length;
  return more > 0
    ? [...lines, `maestro-node.mjs: relay failure more=${String(more)}`]
    : lines;
};

/**
 * The lines a run may print about its relay: the summary on a heartbeat, each
 * failure the relay has not yet printed, the timing of each slow or failed
 * operation request (`split/relay-split.ts`), and each lost turn. Fixed fields alone
 * reach them (`relay-report.ts`); the Node's own log stays on the runner.
 */
export const relayReportLines = async (
  seeded: ReportSource,
  expectedTurns: number,
  { final }: { readonly final: boolean },
): Promise<string[]> => {
  const { stats } = seeded.tap;
  const events = await readTurnEvents(seeded);
  return [
    ...(final
      ? []
      : [
          `maestro-node.mjs: heartbeat relay (${verifySeededRelay(stats, expectedTurns).summary})`,
        ]),
    ...newFailureLines(stats),
    ...relaySplitLines(stats.split, performance.now()),
    ...lostTurnLines({
      acked: stats.ackedTurns,
      ...(events === false ? {} : { events }),
      expectedTurns,
      final,
      minimumAgeMs: LOST_AFTER_MS,
      now: Date.now(),
      seenAt: stats.seenAt,
      streams: stats.streams,
    }),
  ];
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
