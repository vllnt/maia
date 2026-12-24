import { Deferred, Effect } from "effect";

import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  type ConversationActivity,
  ConversationActivityTracker,
} from "../../conversation/index.js";
import { codexRejection } from "../rejection/index.js";
import type {
  CodexJsonLineTransport,
  CodexJsonRouteRegistration,
  CodexTransportFailure,
  CodexTransportFailureEffect,
} from "../transport/index.js";

import { isCodexMcpStartup } from "./session-mcp.js";

export type CodexRpcRecord =
  | {
      readonly error?: unknown;
      readonly id: number;
      readonly kind: "response";
      readonly result?: unknown;
    }
  | {
      readonly id: unknown;
      readonly kind: "request";
      readonly method: string;
      readonly params: unknown;
    }
  | {
      readonly kind: "notification";
      readonly method: string;
      readonly params: unknown;
    }
  | { readonly kind: "other" };

export type CodexRouteBudget = {
  readonly maximumBytes: number;
  readonly maximumChunks: number;
  readonly maximumRecords: number;
};

/** One request/response exchange, such as thread/start. */
export const codexRequestBudget: CodexRouteBudget = {
  maximumBytes: 512 * 1024,
  maximumChunks: 4096,
  maximumRecords: 4096,
};
/** One model turn with its streamed deltas and tool items. */
export const codexTurnBudget: CodexRouteBudget = {
  maximumBytes: 64 * 1024 * 1024,
  maximumChunks: 262_144,
  maximumRecords: 262_144,
};
/**
 * A `thread/resume` answer, which carries the thread's whole history; a long
 * thread's history outgrows one exchange's bound, so it gets a turn's.
 */
export const codexThreadHistoryBudget: CodexRouteBudget = codexTurnBudget;
/**
 * A `config/read` answer: the account's effective configuration, which grows
 * with each project it lists and can outgrow one exchange's bound.
 */
export const codexConfigBudget: CodexRouteBudget = codexTurnBudget;
/** Notifications between turns; renewed for every idle period. */
const codexIdleBudget: CodexRouteBudget = {
  maximumBytes: 1024 * 1024,
  maximumChunks: 8192,
  maximumRecords: 8192,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const classifyCodexRecord = (value: unknown): CodexRpcRecord => {
  if (!isObject(value)) return { kind: "other" };
  const { error, id, method, params, result } = value;
  if (typeof method === "string")
    return id === undefined
      ? { kind: "notification", method, params }
      : { id, kind: "request", method, params };
  if (typeof id === "number") return { error, id, kind: "response", result };
  return { kind: "other" };
};

const itemType = (parameters: unknown): string | undefined => {
  if (!isObject(parameters) || !isObject(parameters.item)) return;
  const { type } = parameters.item;
  return typeof type === "string" ? type : undefined;
};

/** Names a record by method and item type; payload text is never kept. */
export const codexRecordKind = (record: CodexRpcRecord): string => {
  if (record.kind === "request") return `request:${record.method}`;
  if (record.kind !== "notification") return record.kind;
  const type = itemType(record.params);
  return type === undefined ? record.method : `${record.method}:${type}`;
};

export const codexTransportError = (
  failure: CodexTransportFailure,
): NodeRuntimeError => {
  if (failure.reason === "output_limit_exceeded")
    return makeNodeRuntimeError(
      "frame_too_large",
      "The Codex output exceeded its bound.",
    );
  if (failure.reason === "protocol_invalid" && failure.processEnded)
    return makeProcessExitError(
      "The Codex app-server process ended in the middle of a record.",
    );
  if (failure.reason === "protocol_invalid")
    return makeNodeRuntimeError(
      "frame_invalid",
      "Codex produced an invalid protocol record.",
    );
  const message =
    failure.exit === undefined
      ? "The Codex app-server process is unavailable."
      : `The Codex app-server process is unavailable (${failure.exit}).`;
  return failure.reason === "runtime_exited"
    ? makeProcessExitError(message)
    : makeNodeRuntimeError("transport_failed", message);
};

const mapFailure = (
  failure: CodexTransportFailureEffect,
): Effect.Effect<never, NodeRuntimeError> =>
  failure.pipe(Effect.mapError(codexTransportError));

export type CodexServerRequest = Extract<
  CodexRpcRecord,
  { readonly kind: "request" }
>;

type RouteInput = {
  readonly budget: CodexRouteBudget;
  readonly onFailure: (failure: Effect.Effect<never, NodeRuntimeError>) => void;
  readonly onRecord: (record: CodexRpcRecord) => void;
  /**
   * Takes a server request the route answers itself, later, with `respond`;
   * `false` leaves it to the channel, which declines it.
   */
  readonly onRequest?: (request: CodexServerRequest) => boolean;
};

/**
 * JSON-RPC over one app-server transport. One route is active at a time: a
 * phase route while Maia waits for something, an idle route otherwise.
 */
export class CodexSessionChannel {
  readonly #activity = new ConversationActivityTracker();
  readonly #ended = Deferred.makeUnsafe<never, NodeRuntimeError>();
  #idle: CodexJsonRouteRegistration | undefined;
  #idleObserver: ((record: CodexRpcRecord) => void) | undefined;
  #nextId = 10;

  constructor(
    private readonly transport: CodexJsonLineTransport,
    private readonly admittedMcp: ReadonlySet<string> = new Set(),
    private readonly allowsUserMcp = false,
  ) {}

  activity(): ConversationActivity {
    return this.#activity.snapshot();
  }

  /** Ends the Session when the process fails or leaves Maia's worker profile; a host Session, which runs the user's own MCP servers, skips that check. */
  failure(): Effect.Effect<never, NodeRuntimeError> {
    return Effect.raceFirst(
      mapFailure(this.transport.failure()),
      Deferred.await(this.#ended),
    );
  }

  /** Ends the Session with `error`, and with it the worker's process. */
  end(error: NodeRuntimeError): void {
    Deferred.doneUnsafe(this.#ended, Effect.fail(error));
  }

  nextId(): number {
    this.#nextId += 1;
    return this.#nextId;
  }

  notify(method: string, parameters: unknown): void {
    this.transport.write(JSON.stringify({ method, params: parameters }));
  }

  request(input: {
    /** A larger answer than one exchange's default, such as a thread's history. */
    readonly budget?: CodexRouteBudget;
    readonly method: string;
    readonly params: unknown;
    /** A rejection the caller tolerates logs at debug level, not as a warning. */
    readonly quiet?: boolean;
  }): Effect.Effect<unknown, NodeRuntimeError> {
    const id = this.nextId();
    const done = Deferred.makeUnsafe<unknown, NodeRuntimeError>();
    const route = this.route({
      budget: input.budget ?? codexRequestBudget,
      onFailure: (failure) => Deferred.doneUnsafe(done, failure),
      onRecord: (record) => {
        if (record.kind === "notification") this.#idleObserver?.(record);
        if (record.kind !== "response" || record.id !== id) return;
        Deferred.doneUnsafe(
          done,
          responseEffect(record, input.method, input.quiet === true),
        );
      },
    });
    this.send({ id, method: input.method, params: input.params });
    return Deferred.await(done).pipe(
      Effect.ensuring(Effect.sync(route.release)),
    );
  }

  route(input: RouteInput): CodexJsonRouteRegistration {
    this.stopIdle();
    const registration = this.transport.register({
      ...input.budget,
      onFailure: (failure) => {
        input.onFailure(mapFailure(failure));
      },
      onRecord: (value) => {
        const record = this.observe(value);
        if (record.kind !== "request") input.onRecord(record);
        else if (input.onRequest?.(record) === true)
          this.#activity.record(codexRecordKind(record));
        else this.decline(record);
        return "consume";
      },
      outputFailureReason: "output_limit_exceeded",
    });
    // An interrupted turn ends twice; by the second time the next turn may hold
    // the channel, so the first release alone hands it back to the idle route.
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        registration.release();
        this.startIdle();
      },
    };
  }

  send(input: {
    readonly id: number;
    readonly method: string;
    readonly params: unknown;
  }): void {
    this.transport.write(JSON.stringify(input));
  }

  /** Hands every record that arrives between turns to `observer` as well. */
  observeIdle(observer: (record: CodexRpcRecord) => void): void {
    this.#idleObserver = observer;
  }

  startIdle(): void {
    if (this.#idle !== undefined) return;
    this.#idle = this.transport.register({
      ...codexIdleBudget,
      onFailure: () => {
        this.#idle = undefined;
      },
      onRecord: (value) => {
        const record = this.observe(value);
        if (record.kind === "request") this.decline(record);
        else this.#idleObserver?.(record);
        return "consume";
      },
      outputFailureReason: "output_limit_exceeded",
    });
  }

  /** Answers a server request a route took; the id is the vendor's own. */
  respond(id: unknown, result: unknown): void {
    this.transport.write(JSON.stringify({ id, result }));
  }

  /** Refuses a request outside a turn, or one no person can decide. */
  private decline(request: CodexServerRequest): void {
    this.#activity.declined(codexRecordKind(request));
    this.transport.write(
      JSON.stringify({
        error: { code: -32_000, message: "Declined by Maia worker policy." },
        id: request.id,
      }),
    );
  }

  private observe(value: unknown): CodexRpcRecord {
    const record = classifyCodexRecord(value);
    if (record.kind !== "request")
      this.#activity.record(codexRecordKind(record));
    if (
      !this.allowsUserMcp &&
      record.kind === "notification" &&
      isCodexMcpStartup(record, this.admittedMcp)
    )
      Deferred.doneUnsafe(
        this.#ended,
        Effect.fail(
          makeNodeRuntimeError(
            "configuration_invalid",
            "Codex started an MCP server that the worker profile disables.",
          ),
        ),
      );
    return record;
  }

  private stopIdle(): void {
    this.#idle?.release();
    this.#idle = undefined;
  }
}

const responseEffect = (
  record: Extract<CodexRpcRecord, { readonly kind: "response" }>,
  method: string,
  quiet: boolean,
): Effect.Effect<unknown, NodeRuntimeError> =>
  record.error === undefined
    ? Effect.succeed(record.result)
    : codexRejection(method, record.error, { quiet });
