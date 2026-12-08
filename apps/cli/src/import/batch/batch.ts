import {
  ADOPTION_REFUSED_ERROR_CODE,
  type ProtocolError,
  type SessionAdoptConfirmParameters,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewOutcome,
  type SessionAdoptPreviewParameters,
  type SessionAdoptPreviewResult,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { jsonLine } from "../../command-line/emit/index.js";
import { CliArgumentError } from "../../command-line/input/index.js";
import {
  type CliNodeEffect,
  type CliNodeResult,
  newCliIdentifier,
} from "../../local-node/index.js";

import {
  type ManifestEntry,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ENTRIES,
} from "./manifest.js";

const MAX_REASON_CHARACTERS = 300;

const harness = Schema.Literals(VENDOR_EXECUTOR_IDS);
const nativeId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_.:-]{1,200}$/u),
);
const base = { harness, index: Schema.Int, nativeId };
const reason = Schema.String.check(Schema.isMaxLength(MAX_REASON_CHARACTERS));
const sessionId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_.:-]{1,200}$/u),
);

/** What one entry's preview decided; the artifact `--confirm-stdin` takes back. */
const plannedEntry = Schema.Union([
  Schema.Struct({
    ...base,
    commandId: sessionId,
    connectionId: sessionId,
    expiresAt: Schema.String,
    hostAuthority: Schema.optional(Schema.Literal(true)),
    inputDigest: Schema.String,
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    outcome: Schema.Literal("adopt"),
    permission: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
    previewId: Schema.String.check(
      Schema.isPattern(/^adopt_[A-Za-z0-9_-]{43}$/u),
    ),
    role: Schema.optional(Schema.Literals(["orchestrator", "worker"])),
    title: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    workingDirectory: Schema.String.check(Schema.isMaxLength(4096)),
    workspaceId: sessionId,
  }),
  Schema.Struct({ ...base, outcome: Schema.Literal("skipped"), sessionId }),
  Schema.Struct({ ...base, outcome: Schema.Literal("refused"), reason }),
]);

const importPlan = Schema.Struct({
  entries: Schema.Array(plannedEntry).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_IMPORT_ENTRIES),
  ),
  method: Schema.Literal("session.import.preview"),
});

export type ImportPlan = typeof importPlan.Type;
type PlannedEntry = ImportPlan["entries"][number];

/** What one entry came to; each entry gets one. */
export type ImportedEntry = Pick<
  PlannedEntry,
  "harness" | "index" | "nativeId"
> &
  (
    | {
        readonly commandId: string;
        readonly delivery: "duplicate" | "new";
        readonly outcome: "adopted";
        readonly receiptId: string;
        readonly sessionId: string;
      }
    | {
        readonly commandId: string;
        readonly outcome: "not-attempted";
      }
    | {
        readonly commandId: string;
        readonly outcome: "unknown";
        readonly reason: string;
      }
    | { readonly outcome: "refused"; readonly reason: string }
    | { readonly outcome: "skipped"; readonly sessionId?: string }
  );

export type ImportResult = {
  readonly entries: readonly ImportedEntry[];
  readonly method: "session.import.confirm";
};

export type PreviewAdopt = (
  input: SessionAdoptPreviewParameters,
) => CliNodeEffect<SessionAdoptPreviewOutcome>;

export type ConfirmAdopt = (
  input: SessionAdoptConfirmParameters,
) => CliNodeEffect<SessionAdoptConfirmResult>;

const cut = (text: string): string =>
  text.length > MAX_REASON_CHARACTERS
    ? `${text.slice(0, MAX_REASON_CHARACTERS - 1)}…`
    : text;

type Identity = Pick<PlannedEntry, "harness" | "index" | "nativeId">;

const identityOf = ({ harness, index, nativeId }: Identity): Identity => ({
  harness,
  index,
  nativeId,
});

const refusedBy = (
  identity: Identity,
  error: { readonly code: string; readonly message: string },
) =>
  ({
    ...identity,
    outcome: "refused",
    reason: cut(`${error.code}: ${error.message}`),
  }) satisfies PlannedEntry;

/** The labels, role and title the preview echoes, when the entry set them. */
const managerFields = ({ labels, role, title }: SessionAdoptPreviewResult) => ({
  ...(labels === undefined ? {} : { labels }),
  ...(role === undefined ? {} : { role }),
  ...(title === undefined ? {} : { title }),
});

const plannedFrom = (
  identity: Identity,
  commandId: string,
  value: SessionAdoptPreviewOutcome,
): PlannedEntry =>
  "alreadyAdopted" in value
    ? {
        ...identity,
        outcome: "skipped",
        sessionId: value.alreadyAdopted.sessionId,
      }
    : {
        ...identity,
        commandId,
        connectionId: value.connectionId,
        expiresAt: value.expiresAt,
        ...(value.hostAuthority === true
          ? { hostAuthority: true as const }
          : {}),
        inputDigest: value.inputDigest,
        outcome: "adopt",
        ...(value.permission === undefined
          ? {}
          : { permission: value.permission }),
        ...managerFields(value),
        previewId: value.previewId,
        workingDirectory: value.workingDirectory,
        workspaceId: value.workspaceId,
      };

const previewEntry = (entry: ManifestEntry, previewAdopt: PreviewAdopt) => {
  const identity = identityOf(entry);
  return Effect.gen(function* () {
    const commandId = yield* newCliIdentifier("command");
    const answer = yield* previewAdopt({ ...entry.request, commandId });
    return answer.ok
      ? plannedFrom(identity, commandId, answer.value)
      : refusedBy(identity, answer.error);
  });
};

/**
 * The bytes `--json --dry-run` prints: the success envelope around the plan,
 * escaped as the output does, with its newline. `--confirm-stdin` reads that
 * output back, so this is the size that must fit its bound.
 */
export const previewOutputBytes = (plan: ImportPlan): number =>
  new TextEncoder().encode(
    jsonLine({ ok: true, result: { command: "session.import", result: plan } }),
  ).length;

/**
 * Previews every entry on the Node, one at a time, and keeps what each
 * answered: a preview to confirm, the Session that already holds the native
 * session, or the reason the Node cannot adopt it.
 */
export const previewImport = (
  entries: readonly ManifestEntry[],
  previewAdopt: PreviewAdopt,
) =>
  Effect.forEach(entries, (entry) => previewEntry(entry, previewAdopt)).pipe(
    Effect.map((planned): ImportPlan => ({
      entries: planned,
      method: "session.import.preview",
    })),
    Effect.filterOrFail(
      (plan) => previewOutputBytes(plan) <= MAX_IMPORT_BYTES,
      () =>
        new CliArgumentError(
          `The preview artifact exceeds ${String(MAX_IMPORT_BYTES)} bytes, the most '--confirm-stdin' reads; split the import file.`,
        ),
    ),
  );

/** Reads the artifact piped to `--confirm-stdin`; it matches what `--dry-run` printed. */
export const readImportPlan = (value: object): ImportPlan => {
  try {
    return Schema.decodeUnknownSync(importPlan, { onExcessProperty: "error" })(
      value,
    );
  } catch {
    throw new CliArgumentError(
      "The piped preview is invalid; pipe the output of 'maia --json session import --from <file> --dry-run'.",
    );
  }
};

/** The Node's answers that leave an adoption's outcome unknown: it may have committed. */
const AMBIGUOUS_CODES = new Set([
  "deadline_exceeded",
  "outcome_unknown",
  "transport_failed",
]);

type Adopting = Extract<PlannedEntry, { outcome: "adopt" }>;

const failedConfirm = (
  entry: Adopting,
  error: { readonly code: string; readonly message: string },
): ImportedEntry => {
  const identity = identityOf(entry);
  if (error.code === "already_adopted")
    return { ...identity, outcome: "skipped" };
  return AMBIGUOUS_CODES.has(error.code)
    ? {
        ...identity,
        commandId: entry.commandId,
        outcome: "unknown",
        reason: cut(
          `${error.message} Check 'maia receipt show ${entry.commandId}' before importing again.`,
        ),
      }
    : refusedBy(identity, error);
};

/** What differs between the confirmed adoption and the previewed one, if anything. */
const mismatch = (
  entry: Adopting,
  value: SessionAdoptConfirmResult,
): string | undefined => {
  const differs = [
    ["command ID", value.commandId, entry.commandId],
    ["input digest", value.inputDigest, entry.inputDigest],
    ["executor", value.adoption.executor, entry.harness],
    ["native ID", value.adoption.nativeId, entry.nativeId],
    ["connection", value.adoption.connectionId, entry.connectionId],
  ].filter(([, got, wanted]) => got !== wanted);
  return differs.length === 0
    ? undefined
    : differs.map(([name]) => name).join(", ");
};

const confirmed = (
  entry: Adopting,
  value: SessionAdoptConfirmResult,
): ImportedEntry => {
  const differs = mismatch(entry, value);
  return differs === undefined
    ? {
        ...identityOf(entry),
        commandId: entry.commandId,
        delivery: value.delivery,
        outcome: "adopted",
        receiptId: value.receipt.receiptId,
        sessionId: value.session.id,
      }
    : {
        ...identityOf(entry),
        commandId: entry.commandId,
        outcome: "unknown",
        reason: cut(
          `The Node confirmed a different adoption than the preview (${differs}). Check 'maia receipt show ${entry.commandId}' before importing again.`,
        ),
      };
};

const settled = (
  entry: Adopting,
  answer: CliNodeResult<SessionAdoptConfirmResult>,
): ImportedEntry =>
  answer.ok
    ? confirmed(entry, answer.value)
    : failedConfirm(entry, answer.error);

const carried = (entry: Exclude<PlannedEntry, Adopting>): ImportedEntry =>
  entry.outcome === "skipped"
    ? { ...identityOf(entry), outcome: "skipped", sessionId: entry.sessionId }
    : { ...identityOf(entry), outcome: "refused", reason: entry.reason };

type Progress = {
  readonly entries: readonly ImportedEntry[];
  readonly stopped: boolean;
};

const confirmEntry = (
  entry: PlannedEntry,
  stopped: boolean,
  confirmAdopt: ConfirmAdopt,
): Effect.Effect<ImportedEntry, never, SecureRandom.SecureRandom> => {
  if (entry.outcome !== "adopt") return Effect.succeed(carried(entry));
  if (stopped)
    return Effect.succeed({
      ...identityOf(entry),
      commandId: entry.commandId,
      outcome: "not-attempted",
    });
  return confirmAdopt({
    inputDigest: entry.inputDigest,
    previewId: entry.previewId,
  }).pipe(Effect.map((answer) => settled(entry, answer)));
};

/**
 * Confirms each saved preview on its own and never reads the manifest again.
 * After an answer that may have committed, the rest get no attempt, so a
 * person reconciles one command ID before anything else changes.
 */
export const confirmImport = (plan: ImportPlan, confirmAdopt: ConfirmAdopt) =>
  Effect.reduce(
    plan.entries,
    (): Progress => ({ entries: [], stopped: false }),
    (state, entry) =>
      confirmEntry(entry, state.stopped, confirmAdopt).pipe(
        Effect.map((result): Progress => ({
          entries: [...state.entries, result],
          stopped: state.stopped || result.outcome === "unknown",
        })),
      ),
  ).pipe(
    Effect.map(({ entries }): ImportResult => ({
      entries,
      method: "session.import.confirm",
    })),
  );

/** The first entry that did not end adopted or already held, as the error `--json` carries beside `ok: false`. */
export const firstFailure = (
  result: ImportResult,
): ProtocolError | undefined => {
  const failed = result.entries.find(
    (entry) => entry.outcome !== "adopted" && entry.outcome !== "skipped",
  );
  if (failed === undefined) return undefined;
  if (failed.outcome === "refused")
    return {
      code: ADOPTION_REFUSED_ERROR_CODE,
      message: failed.reason,
      retryable: false,
    };
  return {
    code: "outcome_unknown",
    message:
      failed.outcome === "unknown"
        ? failed.reason
        : `Entry ${String(failed.index)} was not attempted.`,
    retryable: false,
  };
};
