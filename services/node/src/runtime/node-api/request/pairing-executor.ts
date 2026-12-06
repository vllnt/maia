import {
  type InvocationContextShowResult,
  type LocalNodeRequestEnvelope,
  type LocalNodeRequestPayload,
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

import { type LocalNodeRequestOutcome, successResponse } from "./executor.js";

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

const denied = (message: string) =>
  makeNodeRuntimeError(SESSION_ROLE_DENIED_ERROR_CODE, message);

/**
 * The secret parameters a paired client never sends, by method (D-356): a
 * browser is no place to type a key, so the operation takes a reference the
 * Node resolves itself. The executor refuses a request carrying one before
 * any handler runs.
 */
const PAIRED_SECRET_PARAMETERS: Readonly<
  Record<
    string,
    { readonly message: string; readonly names: readonly string[] }
  >
> = {
  "connection.gateway.create": {
    message:
      "A paired client never sends an API key. Name the environment variable that holds it, or run 'maia login gateway --api-key-stdin' on the Node's machine.",
    names: ["apiKey"],
  },
};

/** The refusal for a paired request that carries a secret value in; never echoes the value. */
const carriedSecret = ({ method, parameters }: LocalNodeRequestPayload) => {
  const policy = PAIRED_SECRET_PARAMETERS[method];
  return policy?.names.some((name) => Object.hasOwn(parameters, name)) === true
    ? denied(policy.message)
    : undefined;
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
 * redeems once, a credential runs the operations of its role, and its
 * `context.show` names the person who paired it (#539). The resolution,
 * the role gate and the secret-parameter check change nothing, so a refusal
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
      const carried = carriedSecret(request.payload);
      if (carried !== undefined) return yield* Effect.fail(carried);
      if (method === "context.show")
        return {
          response: successResponse(input.person, request.messageId),
          stop: false,
        } satisfies LocalNodeRequestOutcome;
      return yield* input.delegate(request).pipe(
        Effect.annotateLogs({
          clientId: principal.clientId,
          pairingId: principal.pairingId,
        }),
      );
    });
