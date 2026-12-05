import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";
import { sessionExecutorKindEffectSchema } from "../session/effect-schema.js";
import { turnEffectSchema } from "../turn/effect-schema.js";

import {
  MAX_SESSION_COMMAND_ARGUMENT_BYTES,
  MAX_SESSION_COMMAND_DESCRIPTION_LENGTH,
  MAX_SESSION_COMMANDS,
  SESSION_COMMAND_NAME_PATTERN,
  SESSION_COMMAND_REFUSAL_REASONS,
} from "./policy.js";

const utf8 = new TextEncoder();

const commandNameEffectSchema = Schema.String.check(
  Schema.isPattern(SESSION_COMMAND_NAME_PATTERN),
);

const commandArgumentsEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(
    (value) =>
      utf8.encode(value).byteLength <= MAX_SESSION_COMMAND_ARGUMENT_BYTES &&
      !hasControlCharacter(value),
    {
      expected:
        "arguments of at most 4096 UTF-8 bytes with no control character",
    },
  ),
);

/** A Maia operation ID, such as `connection.login.start`. */
const operationIdEffectSchema = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u),
);

const runnableClassEffectSchema = Schema.Literals(["mutating", "read-only"]);

/**
 * One command a Session takes. A runnable one with `takesArguments: false`
 * runs alone: the Node refuses text after it. A refused one says what it
 * changes and, when Maia has one, the operation to use instead. A custom one
 * is the Project's own and carries the description its file gives.
 */
export const sessionCommandEffectSchema = Schema.Union([
  Schema.Struct({
    class: runnableClassEffectSchema,
    name: commandNameEffectSchema,
    takesArguments: Schema.optional(Schema.Literal(false)),
  }),
  Schema.Struct({
    class: Schema.Literal("custom"),
    description: Schema.optional(
      Schema.String.check(
        Schema.isBetweenLength(1, MAX_SESSION_COMMAND_DESCRIPTION_LENGTH),
        Schema.makeFilter((value) => !hasControlCharacter(value), {
          expected: "a description with no control character",
        }),
      ),
    ),
    name: commandNameEffectSchema,
  }),
  Schema.Struct({
    class: Schema.Literal("refused"),
    name: commandNameEffectSchema,
    operation: Schema.optional(operationIdEffectSchema),
    reason: Schema.Literals(SESSION_COMMAND_REFUSAL_REASONS),
  }),
]);

export const sessionCommandListParametersEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
});

/**
 * The commands the Session's executor declares on its transport at the
 * harness version the Session runs, and no other: none before the Session
 * reports a version the declaration holds for. `harnessVersion` is absent
 * when the Session has not reported one.
 */
export const sessionCommandListResultEffectSchema = Schema.Struct({
  commands: Schema.Array(sessionCommandEffectSchema).check(
    Schema.isMaxLength(MAX_SESSION_COMMANDS),
  ),
  executor: sessionExecutorKindEffectSchema,
  harnessVersion: Schema.optional(
    Schema.String.check(Schema.isBetweenLength(1, 64)),
  ),
  method: Schema.Literal("session.command.list"),
  sessionId: protocolIdentifierEffectSchema,
  /** How the executor takes a command; absent when it declares none. */
  transport: Schema.optional(commandNameEffectSchema),
});

/** One command for one Session at the revision its caller read. */
const sessionCommandRequest = {
  arguments: Schema.optional(commandArgumentsEffectSchema),
  command: commandNameEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
};

/** What a person repeats to confirm a command: the request with the preview's digest, proof and expiry. */
const sessionCommandConfirmation = {
  ...sessionCommandRequest,
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: recordedAtEffectSchema,
};

export const sessionCommandSendParametersEffectSchema = Schema.Struct(
  sessionCommandRequest,
);
export const sessionCommandPreviewParametersEffectSchema = Schema.Struct(
  sessionCommandRequest,
);
export const sessionCommandConfirmParametersEffectSchema = Schema.Struct(
  sessionCommandConfirmation,
);

/** The class the executor declares and the seal a person confirms; the Node sends nothing before it. */
export const sessionCommandPreviewResultEffectSchema = Schema.Struct({
  ...sessionCommandConfirmation,
  class: runnableClassEffectSchema,
  method: Schema.Literal("session.command.preview"),
});

/** The turn that carries the command line to the executor, under that turn's `turn.send` receipt. */
const sentFields = {
  delivery: Schema.Literals(["new", "duplicate"]),
  receipt: commandReceiptEffectSchema,
  turn: turnEffectSchema,
};

export const sessionCommandConfirmResultEffectSchema = Schema.Struct({
  ...sentFields,
  class: runnableClassEffectSchema,
  method: Schema.Literal("session.command.confirm"),
});

/**
 * The Node sends a command that reads at once. A mutating one returns its
 * preview, never a receipt, and waits for a person's `session.command.confirm`.
 */
export const sessionCommandSendResultEffectSchema = Schema.Union([
  Schema.Struct({
    ...sentFields,
    class: Schema.Literal("read-only"),
    method: Schema.Literal("session.command.send"),
    outcome: Schema.Literal("sent"),
  }),
  Schema.Struct({
    ...sessionCommandConfirmation,
    class: Schema.Literal("mutating"),
    method: Schema.Literal("session.command.send"),
    outcome: Schema.Literal("preview"),
  }),
]);

export const sessionCommandRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("session.command.list"),
    parameters: sessionCommandListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.command.send"),
    parameters: sessionCommandSendParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.command.preview"),
    parameters: sessionCommandPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.command.confirm"),
    parameters: sessionCommandConfirmParametersEffectSchema,
  }),
]);

export const sessionCommandResultEffectSchema = Schema.Union([
  sessionCommandListResultEffectSchema,
  sessionCommandSendResultEffectSchema,
  sessionCommandPreviewResultEffectSchema,
  sessionCommandConfirmResultEffectSchema,
]);
