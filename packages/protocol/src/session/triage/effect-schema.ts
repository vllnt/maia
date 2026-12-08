import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../../envelope/effect-schema.js";

/**
 * One person's view of one Session: `unread` while something arrived after
 * their read mark (a transcript item, or an inbox item about the Session such
 * as a question, an approval, a failure, a finish or a must-read), and
 * `snoozedUntil` while their snooze holds. A snooze holds until its time
 * passes or until a question, an approval or a failure about the Session
 * arrives after it. Another person's marks never change it.
 */
export const sessionTriageEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
  snoozedUntil: Schema.optional(recordedAtEffectSchema),
  unread: Schema.Boolean,
});

const triageCommandFields = {
  commandId: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
} as const;

/** Marks the Session read for the acting person, as of the Node's clock. */
export const sessionReadMarkParametersEffectSchema =
  Schema.Struct(triageCommandFields);

/**
 * Snoozes the Session for the acting person until `until`, a time after the
 * Node's clock; a later snooze replaces it.
 */
export const sessionSnoozeSetParametersEffectSchema = Schema.Struct({
  ...triageCommandFields,
  until: recordedAtEffectSchema,
});

/** Ends the acting person's snooze of the Session; one without a snooze stays unchanged. */
export const sessionSnoozeClearParametersEffectSchema =
  Schema.Struct(triageCommandFields);

type TriageMethod =
  "session.read.mark" | "session.snooze.clear" | "session.snooze.set";

const triageResult = <TMethod extends TriageMethod>(
  method: TMethod,
  expected: string,
  matches: (triage: typeof sessionTriageEffectSchema.Type) => boolean,
) =>
  Schema.Struct({
    delivery: Schema.Literals(["new", "duplicate"]),
    method: Schema.Literal(method),
    receipt: commandReceiptEffectSchema,
    triage: sessionTriageEffectSchema,
  }).check(
    Schema.makeFilter(
      (result) =>
        result.receipt.method === result.method &&
        result.receipt.target.type === "session" &&
        result.receipt.target.id === result.triage.sessionId &&
        matches(result.triage),
      { expected },
    ),
  );

export const sessionReadMarkResultEffectSchema = triageResult(
  "session.read.mark",
  "a read Session matching its receipt",
  (triage) => !triage.unread,
);

export const sessionSnoozeSetResultEffectSchema = triageResult(
  "session.snooze.set",
  "a snoozed Session matching its receipt",
  (triage) => triage.snoozedUntil !== undefined,
);

export const sessionSnoozeClearResultEffectSchema = triageResult(
  "session.snooze.clear",
  "a Session without a snooze matching its receipt",
  (triage) => triage.snoozedUntil === undefined,
);

export const sessionReadMarkRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.read.mark"),
  parameters: sessionReadMarkParametersEffectSchema,
});

export const sessionSnoozeSetRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.snooze.set"),
  parameters: sessionSnoozeSetParametersEffectSchema,
});

export const sessionSnoozeClearRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.snooze.clear"),
  parameters: sessionSnoozeClearParametersEffectSchema,
});
