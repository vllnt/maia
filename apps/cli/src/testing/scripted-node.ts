import {
  type LocalNodeStatusResult,
  MAIA_PROTOCOL_VERSION,
  type MaiaTransport,
} from "@maiaos/sdk";
import {
  createLocalNodeEffectClient,
  type DiscoveredNodeApiEffectConnection,
} from "@maiaos/sdk/node/effect";
import * as Effect from "effect/Effect";

import {
  type CliDependencies,
  type CliDependencyResolver,
  makeCliDependencies,
} from "../cli/index.js";
import {
  type CliNodeCall,
  type CliNodeConnector,
  makeCallClient,
  makeCliNodeOperations,
} from "../local-node/index.js";

import { NODE_STATUS } from "./node-status.js";

/** What a scripted Node answers one request payload with: a result or a protocol error. */
export type ScriptedAnswer =
  | { readonly error: unknown; readonly ok: false }
  | { readonly ok: true; readonly result: unknown };

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/**
 * A scripted Node knows every ID a test types: it resolves a reference to
 * itself, as the Node resolves an exact ID. Undefined for other requests.
 */
export const exactReference = (
  payload: unknown,
): ScriptedAnswer | undefined => {
  const parameters = field(payload, "parameters");
  const kind = field(parameters, "kind");
  const reference = field(parameters, "reference");
  return field(payload, "method") === "reference.resolve" &&
    typeof kind === "string" &&
    typeof reference === "string"
    ? {
        ok: true,
        result: {
          id: reference,
          kind,
          match: "id",
          method: "reference.resolve",
          outcome: "resolved",
        },
      }
    : undefined;
};

const respond = (
  envelope: Parameters<MaiaTransport["request"]>[0],
  payload: ScriptedAnswer,
) =>
  Promise.resolve({
    correlationId: envelope.messageId,
    kind: "response",
    messageId: "response_01",
    payload,
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

/**
 * A protocol transport that records each request payload in `requests` and
 * answers it with `answer(payload)`, as a Node's response envelope.
 */
export const scriptedTransport = (
  answer: (payload: unknown) => ScriptedAnswer,
  requests: unknown[] = [],
): MaiaTransport => ({
  request: (envelope) => {
    requests.push(envelope.payload);
    return respond(envelope, answer(envelope.payload));
  },
});

/** A transport whose every request succeeds with `result`. */
export const answeringTransport = (
  result: unknown,
  requests: unknown[] = [],
): MaiaTransport => scriptedTransport(() => ({ ok: true, result }), requests);

/**
 * A discovered Node connection: the real SDK client over `transport`, with
 * `status` as the status discovery read. Its descriptor is never read.
 */
export const scriptedConnection = (
  transport: MaiaTransport,
  status: LocalNodeStatusResult = NODE_STATUS,
): DiscoveredNodeApiEffectConnection => ({
  client: createLocalNodeEffectClient(transport),
  get descriptor(): never {
    throw new Error("Unexpected descriptor access.");
  },
  status,
});

/** A connector that opens `connection` for every command. */
export const scriptedConnector =
  (connection: DiscoveredNodeApiEffectConnection): CliNodeConnector =>
  () =>
    Effect.succeed(connection);

/** A connector that finds no Node: every Node-backed command reports it unavailable. */
export const absentNodeConnector: CliNodeConnector = () =>
  Effect.fail(new Error("No Node in this test."));

/**
 * A local Node that registered no remote Node: a command that addresses
 * every Node addresses it alone.
 */
export const NO_REMOTE_NODES: Pick<CliDependencies, "listRemoteNodes"> = {
  listRemoteNodes: () =>
    Effect.succeed({
      ok: true,
      value: { method: "node.remote.list", nodes: [] },
    }),
};

/** Without a reference, a scripted Node has no registered folder and no selection. */
const NO_DEFAULT: ScriptedAnswer = {
  error: {
    code: "resource_not_found",
    message:
      "No registered Project contains this folder and no Workspace is selected.",
    retryable: false,
  },
  ok: false,
};

/**
 * The CLI's production dependencies over `connector`, with `overrides`
 * replacing single members. Its typed call resolves each reference a test
 * types to itself, as the Node resolves an exact ID; a test of resolution
 * overrides `call`.
 */
export const scriptedDependencies =
  (
    connector: CliNodeConnector,
    overrides: Partial<CliDependencies> = {},
  ): CliDependencyResolver =>
  (profile, remote) => ({
    ...makeCliDependencies(connector)(profile, remote),
    call: scriptedCall((payload) => exactReference(payload) ?? NO_DEFAULT),
    ...overrides,
  });

/**
 * The real typed call (the SDK client over a scripted transport) that answers
 * each payload with `answer(payload)` and records it in `requests`.
 */
export const scriptedCall = (
  answer: (payload: unknown) => ScriptedAnswer,
  requests: unknown[] = [],
): CliNodeCall =>
  makeCallClient(
    makeCliNodeOperations({
      connector: scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      discoveryOptions: {},
    }),
  ).call;
