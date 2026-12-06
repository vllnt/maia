import * as Schema from "effect/Schema";

import {
  displayNameEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { machinePrincipalEffectSchema } from "../machine-principal/effect-schema.js";
import { sessionRoleEffectSchema } from "../session-guard/effect-schema.js";

import {
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS,
  MAX_INVOCATION_CONTEXT_PROJECTION_BYTES,
} from "./policy.js";
import { INVOCATION_CONTEXT_SCHEMA_VERSION } from "./version.js";

const utf8 = new TextEncoder();

const emptyParametersEffectSchema = Schema.Record(Schema.String, Schema.Never);

const allowedActionCodeEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u),
);

const relatedIdsEffectSchema = Schema.Struct({
  agentId: Schema.optional(protocolIdentifierEffectSchema),
  attemptId: Schema.optional(protocolIdentifierEffectSchema),
  cursor: Schema.optional(protocolIdentifierEffectSchema),
  dispatchId: Schema.optional(protocolIdentifierEffectSchema),
  instanceId: Schema.optional(protocolIdentifierEffectSchema),
  mailboxId: Schema.optional(protocolIdentifierEffectSchema),
  /** A Session credential's own Project, which its Project-scoped tools name. */
  projectId: Schema.optional(protocolIdentifierEffectSchema),
  runId: Schema.optional(protocolIdentifierEffectSchema),
  sessionId: Schema.optional(protocolIdentifierEffectSchema),
  taskId: Schema.optional(protocolIdentifierEffectSchema),
  workspaceId: Schema.optional(protocolIdentifierEffectSchema),
});

const invocationContextShowResultStructEffectSchema = Schema.Struct({
  /** `actor_local_user`, or `actor_<session-id>` for a Session credential. */
  actorId: protocolIdentifierEffectSchema,
  allowedActions: Schema.Array(allowedActionCodeEffectSchema).check(
    Schema.isMaxLength(MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS),
  ),
  attachmentUsed: Schema.Boolean,
  contextRevision: Schema.String.check(
    Schema.isBetweenLength(1, 19),
    Schema.isPattern(/^(?:0|[1-9]\d*)$/u),
  ),
  /** `session` when a Session's own credential authenticated the request. */
  credential: Schema.optional(Schema.Literal("session")),
  deviceId: Schema.optional(protocolIdentifierEffectSchema),
  expiresAt: Schema.optional(recordedAtEffectSchema),
  issuedAt: Schema.optional(recordedAtEffectSchema),
  /** The server-resolved grants of an enrolled Execution Node, present on a `machine` principal alone. */
  machine: Schema.optional(machinePrincipalEffectSchema),
  method: Schema.Literal("context.show"),
  nodeId: Schema.optional(protocolIdentifierEffectSchema),
  /**
   * `person` when a paired client or a panel session asks: the person who
   * paired it, by the actor ID their work carries and the name to show.
   */
  principal: Schema.Struct({
    displayName: Schema.optional(displayNameEffectSchema),
    id: protocolIdentifierEffectSchema,
    kind: Schema.Literals(["client", "session", "machine", "person"]),
  }),
  related: Schema.optional(relatedIdsEffectSchema),
  /** The role of a Session credential; an Invocation attachment has none. */
  role: Schema.optional(sessionRoleEffectSchema),
  schemaVersion: Schema.Literal(INVOCATION_CONTEXT_SCHEMA_VERSION),
});

type InvocationContextShowResultValue =
  typeof invocationContextShowResultStructEffectSchema.Type;

const encodedProjectionIsBounded = (
  value: InvocationContextShowResultValue,
): boolean =>
  utf8.encode(JSON.stringify(value)).byteLength <=
  MAX_INVOCATION_CONTEXT_PROJECTION_BYTES;

const allowedActionsAreUnique = (
  value: InvocationContextShowResultValue,
): boolean =>
  new Set(value.allowedActions).size === value.allowedActions.length;

const clientProjectionIsExact = (
  value: InvocationContextShowResultValue,
): boolean =>
  value.principal.kind !== "client" ||
  (!value.attachmentUsed &&
    value.actorId === "actor_local_user" &&
    value.credential === undefined &&
    value.role === undefined &&
    value.deviceId === undefined &&
    value.expiresAt === undefined &&
    value.issuedAt === undefined &&
    value.nodeId === undefined &&
    value.related === undefined);

const sessionProjectionIsExact = (
  value: InvocationContextShowResultValue,
): boolean =>
  value.principal.kind !== "session" ||
  ((value.credential === "session"
    ? !value.attachmentUsed &&
      value.actorId === `actor_${value.principal.id}` &&
      value.role !== undefined
    : value.attachmentUsed &&
      value.actorId === "actor_local_user" &&
      value.role === undefined) &&
    value.deviceId === undefined &&
    value.expiresAt !== undefined &&
    value.issuedAt !== undefined &&
    value.nodeId === undefined &&
    value.related?.sessionId === value.principal.id &&
    value.related.workspaceId !== undefined &&
    value.related.agentId === undefined &&
    value.related.attemptId === undefined &&
    value.related.cursor === undefined &&
    value.related.dispatchId === undefined &&
    value.related.instanceId === undefined &&
    value.related.mailboxId === undefined &&
    value.related.runId === undefined &&
    value.related.taskId === undefined);

/** A person carries a display name, and no other principal does. */
const personProjectionIsExact = (
  value: InvocationContextShowResultValue,
): boolean =>
  value.principal.kind === "person"
    ? value.principal.displayName !== undefined &&
      value.principal.id === INVOCATION_CONTEXT_ACTOR_LOCAL_USER &&
      value.actorId === INVOCATION_CONTEXT_ACTOR_LOCAL_USER &&
      !value.attachmentUsed &&
      value.credential === undefined &&
      value.role === undefined &&
      value.deviceId === undefined &&
      value.expiresAt === undefined &&
      value.issuedAt === undefined &&
      value.nodeId === undefined &&
      value.related === undefined
    : value.principal.displayName === undefined;

const machineProjectionIsExact = (
  value: InvocationContextShowResultValue,
): boolean =>
  value.principal.kind === "machine"
    ? value.machine !== undefined &&
      value.actorId === `actor_${value.principal.id}` &&
      !value.attachmentUsed &&
      value.allowedActions.length === 0 &&
      value.credential === undefined &&
      value.role === undefined &&
      value.deviceId === undefined &&
      value.expiresAt === undefined &&
      value.issuedAt === undefined &&
      value.nodeId === undefined &&
      value.related === undefined
    : value.machine === undefined;

export const invocationContextShowParametersEffectSchema =
  emptyParametersEffectSchema;

export const invocationContextShowResultEffectSchema =
  invocationContextShowResultStructEffectSchema.check(
    Schema.makeFilter(allowedActionsAreUnique, {
      expected: "unique Invocation-context allowed-action codes",
    }),
    Schema.makeFilter(clientProjectionIsExact, {
      expected:
        "a Client Invocation-context projection without attachment, related IDs, or issue/expiry timestamps",
    }),
    Schema.makeFilter(sessionProjectionIsExact, {
      expected:
        "a Session Invocation-context projection, by attachment or by its own credential with its role and actor, with Session/Workspace related IDs",
    }),
    Schema.makeFilter(personProjectionIsExact, {
      expected:
        "a person Invocation-context projection by the paired person's actor ID and display name alone, with no Session or attachment fields",
    }),
    Schema.makeFilter(machineProjectionIsExact, {
      expected:
        "a machine Invocation-context projection by its Execution Node identity and grants alone, with no user, Session or attachment fields",
    }),
    Schema.makeFilter(encodedProjectionIsBounded, {
      expected:
        "an encoded Invocation-context projection of at most 16384 UTF-8 bytes",
    }),
  );

export const invocationContextRequestPayloadEffectSchema = Schema.Struct({
  method: Schema.Literal("context.show"),
  parameters: invocationContextShowParametersEffectSchema,
});

export const invocationContextSuccessResultEffectSchema =
  invocationContextShowResultEffectSchema;
