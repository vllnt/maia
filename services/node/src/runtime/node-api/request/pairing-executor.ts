import {
  type InvocationContextShowResult,
  isLoopbackGatewayBaseUrl,
  type LocalNodeRequestEnvelope,
  type LocalNodeRequestPayload,
  type NodeApiStreamOperationId,
  type PairingRedeemResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureOperationDescriptor,
} from "@maiaos/protocol/feature-registry";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  type LocalNodeRequestOutcome,
  successResponse,
} from "./answer-status/index.js";
import { CallerOperations } from "./caller-operations.js";

type PairingRole = "operator" | "reader";

/** What a pairing secret resolves to: a client's credential with its role, or a code that may redeem. */
export type PairingSecretPrincipal =
  | {
      readonly clientId: string;
      readonly kind: "credential";
      readonly pairingId: string;
      readonly role: PairingRole;
    }
  | { readonly kind: "code"; readonly pairingId: string };

export type PairingCredentialExecutorInput = {
  /** Runs an operation the credential's role admits, as the Node's operator. */
  readonly delegate: (
    request: LocalNodeRequestEnvelope,
  ) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;
  /** What `context.show` answers a credential: the person who paired it, never the operator's own client. */
  readonly person: InvocationContextShowResult;
  /** Uses up the code of one pairing for one client; a later call finds none. */
  readonly redeem: (input: {
    readonly clientId: string;
    readonly commandId: string;
    readonly pairingId: string;
  }) => Effect.Effect<Omit<PairingRedeemResult, "method">, NodeRuntimeError>;
  /** Every failure is `authentication_failed` and names why. */
  readonly resolve: (
    secret: string,
  ) => Effect.Effect<PairingSecretPrincipal, NodeRuntimeError>;
};

export type PairingCredentialRequestExecutor = (
  request: LocalNodeRequestEnvelope,
  secret: string,
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

/**
 * The registry decides what a role reaches, so a new operation stays out of
 * both roles until its descriptor marks it `paired`. Access setup never is: it
 * works through a person on the Node, whatever role a credential holds. A
 * reader holds the paired operations that read; an operator holds every
 * paired operation. A read marked `operatorOnly` stays with the operator.
 * Both read `node.status`.
 */
const ROLE_OPERATIONS: Readonly<Record<PairingRole, ReadonlySet<string>>> =
  (() => {
    const operations: readonly MaiaFeatureOperationDescriptor[] =
      MAIA_FEATURE_OPERATIONS;
    const admitted = operations.filter(({ projections }) => projections.paired);
    return {
      operator: new Set([
        "node.status",
        ...admitted.map(({ method }) => method),
      ]),
      reader: new Set([
        "node.status",
        ...admitted
          .filter(
            ({ policy, projections }) =>
              policy.risk === "read" && projections.operatorOnly !== true,
          )
          .map(({ method }) => method),
      ]),
    };
  })();

/**
 * The read whose role rule each Node API stream follows: the journal streams
 * carry what `events.read` reads. No paired read serves a Session's live
 * items, so `session.attach` opens for the operator role alone.
 */
const STREAM_READS: Readonly<
  Record<NodeApiStreamOperationId, string | undefined>
> = {
  "events.watch": "events.read",
  "observe.events": "events.read",
  "session.attach": undefined,
};

/** Whether a pairing role opens a stream, by the rule of the read that serves its data. */
export const pairingRoleOpensStream = (
  role: PairingRole,
  operationId: NodeApiStreamOperationId,
): boolean => {
  const read = STREAM_READS[operationId];
  return read === undefined
    ? role === "operator"
    : ROLE_OPERATIONS[role].has(read);
};

const denied = (message: string) =>
  makeNodeRuntimeError(SESSION_ROLE_DENIED_ERROR_CODE, message);

const KEY_SENT =
  "A paired client never sends an API key. Name the environment variable that holds it, or run 'maia login gateway --api-key-stdin' on the Node's machine.";
const REMOTE_GATEWAY =
  "A paired client adds a gateway at a loopback base URL on the Node's machine only. Add a remote gateway with 'maia login gateway' on the Node's machine.";

/**
 * A paired gateway names the Node variable that holds its key, since a
 * browser is no place to type one; and since the Node sends that key to the
 * base URL, it sits on the Node's loopback, never on a host the key would
 * travel to.
 */
const gatewayRefusal = (parameters: object) => {
  if (Object.hasOwn(parameters, "apiKey")) return KEY_SENT;
  const baseUrl: unknown = Reflect.get(parameters, "baseUrl");
  return typeof baseUrl === "string" && isLoopbackGatewayBaseUrl(baseUrl)
    ? undefined
    : REMOTE_GATEWAY;
};

const PRIVATE_WEBHOOK =
  "A paired client adds a webhook that reaches public addresses only. Add one that may reach the Node's loopback or private network on the Node's machine.";

/**
 * A webhook that allows private addresses makes the Node post to its own
 * loopback and network, which a client on another machine may not reach
 * itself. A person on the Node's machine adds one; a paired client never does.
 */
export const addsPrivateWebhook = (parameters: object): boolean => {
  const change: unknown = Reflect.get(parameters, "change");
  if (typeof change !== "object" || change === null) return false;
  if (Reflect.get(change, "kind") !== "add") return false;
  const spec: unknown = Reflect.get(change, "spec");
  return (
    typeof spec !== "object" ||
    spec === null ||
    Reflect.get(spec, "allowPrivate") !== false
  );
};

const webhookRefusal = (parameters: object) =>
  addsPrivateWebhook(parameters) ? PRIVATE_WEBHOOK : undefined;

/**
 * What a paired client may not ask, by method (D-356), each with its fixed
 * refusal. The executor refuses such a request before any handler runs, and
 * the words never echo a parameter.
 */
const PAIRED_REFUSALS: Readonly<
  Record<string, (parameters: object) => string | undefined>
> = {
  "connection.gateway.create": gatewayRefusal,
  "webhooks.change.confirm": webhookRefusal,
  "webhooks.change.preview": webhookRefusal,
};

/** The refusal of a paired request its method's policy forbids. */
const pairedRefusal = ({ method, parameters }: LocalNodeRequestPayload) => {
  const message = PAIRED_REFUSALS[method]?.(parameters);
  return message === undefined ? undefined : denied(message);
};

const redeemOnly = (method: string) =>
  denied(
    `A pairing code redeems itself with node.pairing.redeem and calls nothing else, not ${method}.`,
  );

const roleDenied = (role: PairingRole, method: string) =>
  denied(
    `The ${role} role of this pairing credential does not allow ${method}.`,
  );

/** A code redeems with `node.pairing.redeem` and nothing else. */
const redeemWithCode = (
  input: PairingCredentialExecutorInput,
  request: LocalNodeRequestEnvelope,
  pairingId: string,
) => {
  const { messageId, payload } = request;
  if (payload.method !== "node.pairing.redeem")
    return Effect.fail(redeemOnly(payload.method));
  const { clientId, commandId } = payload.parameters;
  return input.redeem({ clientId, commandId, pairingId }).pipe(
    Effect.map((receipt): LocalNodeRequestOutcome => ({
      response: successResponse(
        { ...receipt, method: payload.method },
        messageId,
      ),
      stop: false,
    })),
  );
};

/**
 * Authenticates a pairing secret, then admits what that secret is for: a code
 * redeems once, a credential runs the operations of its role (and names
 * them as `CallerOperations` to the reads a request makes for it), and its
 * `context.show` names the person who paired it (#539). The resolution,
 * the role gate and the paired refusals change nothing, so a refusal
 * runs before any handler or write to storage.
 */
export const makePairingCredentialRequestExecutor =
  (input: PairingCredentialExecutorInput): PairingCredentialRequestExecutor =>
  (request, secret) =>
    Effect.gen(function* () {
      const principal = yield* input.resolve(secret);
      if (principal.kind === "code")
        return yield* redeemWithCode(input, request, principal.pairingId);
      const { method } = request.payload;
      if (!ROLE_OPERATIONS[principal.role].has(method))
        return yield* Effect.fail(roleDenied(principal.role, method));
      const refusal = pairedRefusal(request.payload);
      if (refusal !== undefined) return yield* Effect.fail(refusal);
      if (method === "context.show")
        return {
          response: successResponse(input.person, request.messageId),
          stop: false,
        } satisfies LocalNodeRequestOutcome;
      return yield* input.delegate(request).pipe(
        Effect.provideService(CallerOperations, {
          kind: "role",
          operations: ROLE_OPERATIONS[principal.role],
          role: principal.role,
        }),
        Effect.annotateLogs({
          clientId: principal.clientId,
          pairingId: principal.pairingId,
        }),
      );
    });
