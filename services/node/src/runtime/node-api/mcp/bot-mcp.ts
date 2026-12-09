import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import {
  type BotConfirmationRequired,
  type BotRole,
  botToolDefinitions,
  type CoordinatorToolDefinition,
  type LocalNodeRequestEnvelope,
  MAIA_PROTOCOL_VERSION,
  NODE_API_MCP_PATH,
  nodeApiHttpRequestSchema,
  receiptGetResultSchema,
} from "@maiaos/protocol";
import { Context, Effect, Layer, Predicate, Schema } from "effect";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

import { receiptNotFound } from "../../../command-receipt/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  toProtocolError,
} from "../../errors/index.js";
import {
  invalidFrame,
  type LocalNodeRequestExecutor,
  withWorkerRole,
} from "../request/index.js";

/** The bot a token names, as the Node's store resolves it. */
export type BotCaller = {
  readonly name: string;
  readonly principalId: string;
  readonly role: BotRole;
};

export type BotMcpInput = {
  /** Runs a read operation as the Node's operator. A bot never reaches an operation that changes something. */
  readonly delegate: (
    request: LocalNodeRequestEnvelope,
  ) => ReturnType<LocalNodeRequestExecutor>;
  /**
   * Stores a change a bot proposes as a confirmation item in its person's
   * inbox and answers with what that person reads (B4). Nothing runs.
   */
  readonly propose: (proposal: {
    readonly bot: BotCaller;
    readonly operation: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<BotConfirmationRequired, NodeRuntimeError>;
  /** The bot an active token names; an unknown, malformed or revoked token fails with `authentication_failed`. */
  readonly resolve: (
    token: string,
  ) => Effect.Effect<BotCaller, NodeRuntimeError>;
  readonly version: string;
};

/** One call as the HTTP listener read it, without the bearer: the token never reaches a handler. */
export type BotMcpCall = {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: string;
};

export type BotMcpAnswer = {
  readonly body: Uint8Array;
  readonly contentType?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
};

/** What the Node API serves at `/mcp`. */
export type BotMcpEndpoint = {
  /** The bot a token names, checked against the store on every call. */
  readonly authenticate: (
    token: string,
  ) => Effect.Effect<BotCaller, NodeRuntimeError>;
  readonly serve: (
    caller: BotCaller,
    call: BotMcpCall,
  ) => Effect.Effect<BotMcpAnswer, NodeRuntimeError>;
};

class CurrentBot extends Context.Service<CurrentBot, BotCaller>()(
  "@maiaos/node/runtime/mcp/CurrentBot",
) {}

const SUBSCRIPTION_METHOD = "subscriptions/listen";
const decodeMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

const newMessageId = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const id = yield* Effect.orDie(crypto.uuidV4());
  return `request_${id.replaceAll("-", "")}`;
}).pipe(Effect.provide(NodeCrypto.layer));

const textResult = (value: unknown, isError = false) =>
  new McpSchema.CallToolResult({
    content: [{ text: JSON.stringify(value), type: "text" }],
    ...(isError ? { isError } : {}),
  });

const failure = (error: NodeRuntimeError) =>
  textResult({ error: toProtocolError(error) }, true);

const toolFor = (definition: CoordinatorToolDefinition): McpSchema.Tool =>
  new McpSchema.Tool({
    annotations: {
      destructiveHint: definition.destructive,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: definition.readOnly,
    },
    description: definition.description,
    inputSchema: definition.inputSchema,
    name: definition.name,
  });

/** One tool call as the Node operation it names, checked against the operation's schema. */
const parseCall = (operation: string, parameters: unknown) =>
  newMessageId.pipe(
    Effect.flatMap((messageId) =>
      Effect.try({
        catch: invalidFrame,
        try: () =>
          nodeApiHttpRequestSchema.parse({
            kind: "request",
            messageId,
            payload: { method: operation, parameters },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
      }),
    ),
  );

/** The bot a request runs for. Without one, the tool fails closed. */
const currentBot = Effect.withFiber<BotCaller | undefined>((fiber) =>
  Effect.succeed(Context.getOrUndefined(fiber.context, CurrentBot)),
);

/**
 * The answer to a tool that would change something. The operation did not run
 * and holds no receipt: the Node stored the proposal for the bot's person, who
 * confirms the change or refuses it from their inbox.
 */
const proposeChange = (
  input: BotMcpInput,
  caller: BotCaller,
  {
    operation,
    parameters,
  }: {
    readonly operation: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  },
) =>
  input.propose({ bot: caller, operation, parameters }).pipe(
    Effect.tap((required) =>
      Effect.logInfo("maia.node.bot_mcp.confirmation_required", {
        itemId: required.confirmation.itemId,
        operation,
        principalId: caller.principalId,
      }),
    ),
    Effect.map((required) => textResult(required)),
    Effect.catch((error) => Effect.succeed(failure(error))),
  );

const runRead = (input: BotMcpInput, request: LocalNodeRequestEnvelope) =>
  input.delegate(request).pipe(
    Effect.map(({ response: { payload } }) =>
      payload.ok
        ? textResult(payload.result)
        : textResult({ error: payload.error }, true),
    ),
    Effect.catch((error) => Effect.succeed(failure(error))),
  );

/**
 * A bot reads the receipts it made or proposed (D-335). Another principal's
 * receipt answers as an unknown command ID does, so the answer never shows
 * that the receipt exists.
 */
const runReceiptRead = (
  input: BotMcpInput,
  caller: BotCaller,
  request: LocalNodeRequestEnvelope,
) =>
  input.delegate(request).pipe(
    Effect.map(({ response: { payload } }) => {
      if (!payload.ok) return textResult({ error: payload.error }, true);
      const read = receiptGetResultSchema.safeParse(payload.result);
      const receipt = read.success ? read.data.receipt : undefined;
      return receipt?.actorId === caller.principalId ||
        receipt?.proposedBy === caller.principalId
        ? textResult(payload.result)
        : failure(receiptNotFound());
    }),
    Effect.catch((error) => Effect.succeed(failure(error))),
  );

/**
 * The read a change runs first, as the operator, so a request the Node would
 * refuse fails by name instead of reaching a person's inbox: an undeclared or
 * refused Session command fails with `session_command_refused` (D-327). The
 * preview's seal never reaches the bot.
 */
const CHECKED_CHANGES: ReadonlyMap<string, string> = new Map([
  ["session.command.send", "session.command.preview"],
]);

const checkThenPropose = (
  input: BotMcpInput,
  caller: BotCaller,
  request: LocalNodeRequestEnvelope,
) => {
  const { method, parameters } = request.payload;
  const check = CHECKED_CHANGES.get(method);
  // The proposal stores an inbox item, so it waits for the check to pass.
  const propose = Effect.suspend(() =>
    proposeChange(input, caller, { operation: method, parameters }),
  );
  if (check === undefined) return propose;
  return parseCall(check, parameters).pipe(
    Effect.flatMap(input.delegate),
    Effect.flatMap(({ response: { payload } }) =>
      payload.ok
        ? propose
        : Effect.succeed(textResult({ error: payload.error }, true)),
    ),
    Effect.catch((error) => Effect.succeed(failure(error))),
  );
};

/** The required fields of a tool's input that a call left out, in the tool's order. */
const missingFields = (
  definition: CoordinatorToolDefinition,
  payload: unknown,
): readonly string[] => {
  const { required } = definition.inputSchema;
  if (!Array.isArray(required)) return [];
  const given = typeof payload === "object" && payload !== null ? payload : {};
  return required.filter(
    (field): field is string => typeof field === "string" && !(field in given),
  );
};

/** A call the schema refuses names the required fields it left out, when it left some out. */
const invalidCall = (
  definition: CoordinatorToolDefinition,
  payload: unknown,
  error: NodeRuntimeError,
): NodeRuntimeError => {
  const missing = missingFields(definition, payload);
  return error.code !== "frame_invalid" || missing.length === 0
    ? error
    : makeNodeRuntimeError(
        "frame_invalid",
        `The ${definition.name} input misses ${missing.join(", ")}.`,
      );
};

const toolHandler =
  (input: BotMcpInput, definition: CoordinatorToolDefinition) =>
  (payload: unknown) =>
    Effect.gen(function* () {
      const caller = yield* currentBot;
      if (caller === undefined)
        return textResult({ error: "No bot made this call." }, true);
      const { operation, readOnly } = definition;
      const parsed = yield* Effect.result(parseCall(operation, payload ?? {}));
      if (parsed._tag === "Failure")
        return failure(invalidCall(definition, payload, parsed.failure));
      if (!readOnly)
        return yield* checkThenPropose(
          input,
          caller,
          withWorkerRole(parsed.success),
        );
      return yield* operation === "receipt.get"
        ? runReceiptRead(input, caller, parsed.success)
        : runRead(input, parsed.success);
    });

const registerTools = (
  input: BotMcpInput,
  definitions: readonly CoordinatorToolDefinition[],
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    yield* Effect.forEach(
      definitions,
      (definition) =>
        server.addTool({
          annotations: Context.empty(),
          handle: toolHandler(input, definition),
          tool: toolFor(definition),
        }),
      { discard: true },
    );
  });

/** One MCP server for one role: it lists the tools of that role and no others. */
const makeRoleHandler = (input: BotMcpInput, role: BotRole) =>
  HttpRouter.toHttpEffect(
    Layer.effectDiscard(registerTools(input, botToolDefinitions(role))).pipe(
      Layer.provide(
        McpServer.layerHttp({
          name: "maia",
          path: NODE_API_MCP_PATH,
          protocols: [McpProtocol.v2026_07_28],
          version: input.version,
        }),
      ),
    ),
  ).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "The bot MCP endpoint could not be built.",
      ),
    ),
  );

type RoleHandlers = Readonly<
  Record<BotRole, Effect.Success<ReturnType<typeof makeRoleHandler>>>
>;

const answerOf = (
  response: HttpServerResponse.HttpServerResponse,
): Effect.Effect<BotMcpAnswer, NodeRuntimeError> => {
  const { body, headers, status } = response;
  if (body._tag !== "Uint8Array" && body._tag !== "Empty")
    return Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The bot MCP endpoint answers one complete message, never a stream.",
      ),
    );
  return Effect.succeed({
    body: body._tag === "Empty" ? new Uint8Array() : body.body,
    ...(body._tag === "Uint8Array" && body.contentType !== undefined
      ? { contentType: body.contentType }
      : {}),
    headers: Object.fromEntries(
      Object.entries(headers).filter(
        ([name]) => name !== "content-length" && name !== "content-type",
      ),
    ),
    status,
  });
};

const refused = (message: string) =>
  makeNodeRuntimeError("frame_invalid", message);

const isSingleCall = (message: unknown) =>
  !Array.isArray(message) &&
  !(
    Predicate.hasProperty(message, "method") &&
    message.method === SUBSCRIPTION_METHOD
  );

/**
 * A call is one JSON-RPC message with one answer. A batch and a long-lived
 * subscription fail before any handler runs, so a bot holds no stream open on
 * the Node.
 */
const requireSingleCall = ({ body, method }: BotMcpCall) =>
  method === "POST"
    ? decodeMessage(new TextDecoder().decode(body)).pipe(
        Effect.mapError(() =>
          refused("The MCP request body must be one JSON message."),
        ),
        Effect.filterOrFail(isSingleCall, () =>
          refused("A bot sends one MCP message per request, with no stream."),
        ),
        Effect.asVoid,
      )
    : Effect.void;

const webRequestOf = ({ body, headers, method }: BotMcpCall) =>
  HttpServerRequest.fromWeb(
    new Request(`http://node.invalid${NODE_API_MCP_PATH}`, {
      body: method === "POST" ? body : undefined,
      headers,
      method,
    }),
  );

const serveCall = (
  handlers: RoleHandlers,
  caller: BotCaller,
  call: BotMcpCall,
) =>
  requireSingleCall(call).pipe(
    Effect.andThen(() =>
      handlers[caller.role].pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          webRequestOf(call),
        ),
        Effect.provideService(CurrentBot, caller),
        Effect.scoped,
        Effect.mapError(() =>
          makeNodeRuntimeError(
            "transport_failed",
            "The bot MCP request could not be served.",
          ),
        ),
      ),
    ),
    Effect.flatMap(answerOf),
    Effect.annotateLogs({
      botPrincipalId: caller.principalId,
      botRole: caller.role,
    }),
  );

/**
 * The remote MCP endpoint for bot principals (B3). Every call authenticates
 * its own token, so a token revoked between two calls fails the next one and
 * no call reads another call's bot. A tool that reads runs as the Node's
 * operator through `delegate`. A tool that would change something answers with
 * a confirmation request for a person and runs nothing.
 */
export const makeBotMcp = Effect.fn("BotMcp.make")(function* (
  input: BotMcpInput,
) {
  const handlers: RoleHandlers = {
    operator: yield* makeRoleHandler(input, "operator"),
    reader: yield* makeRoleHandler(input, "reader"),
  };
  return {
    authenticate: input.resolve,
    serve: (caller, call) => serveCall(handlers, caller, call),
  } satisfies BotMcpEndpoint;
});
