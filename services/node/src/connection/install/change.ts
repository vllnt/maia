import type {
  CommandReceipt,
  ConnectionExecutor,
  HarnessInstallConfirmParameters,
  HarnessInstallConfirmResult,
  HarnessInstallPreviewParameters,
  HarnessInstallPreviewResult,
  HarnessUpdateConfirmResult,
  HarnessUpdatePreviewResult,
} from "@maiaos/protocol";
import {
  harnessInstallConfirmResultSchema,
  harnessInstallPreviewResultSchema,
  harnessUpdateConfirmResultSchema,
  harnessUpdatePreviewResultSchema,
} from "@maiaos/protocol";
import { Effect, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";

import type { ChangeKind, ChangeMode, PlanServices } from "./plan.js";
import { planChange } from "./plan.js";
import { CHANGE_METHOD, changeDigest, type ChangeRequest } from "./store.js";

export type HarnessChangeStore = {
  readonly commit: (input: {
    readonly actorId: string;
    readonly kind: ChangeKind;
    readonly parameters: HarnessInstallConfirmParameters;
    readonly resultJson: string;
  }) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  readonly replay: (
    actorId: string,
    change: ChangeRequest,
  ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
};

type PreviewBinding = {
  readonly actorId: string;
  readonly commandId: string;
  readonly inputDigest: string;
};

/** What an install or update needs of a Node. */
export type HarnessChangeServices = PlanServices & {
  /** Plans and applies the approval of the installed binary. */
  readonly approve: (
    commandId: string,
    executor: ConnectionExecutor,
  ) => Effect.Effect<CommandReceipt, NodeRuntimeError>;
  /** The Node's short-lived preview proofs, shared with `maia setup`. */
  readonly previews: {
    /** Fails unless the proof is fresh and bound to this actor, command and digest. */
    readonly claim: (
      check: PreviewBinding & { readonly proof: string },
    ) => Effect.Effect<unknown, NodeRuntimeError>;
    readonly issue: (binding: PreviewBinding) => Effect.Effect<
      {
        readonly expiresAt: string;
        readonly issuedAt: string;
        readonly proof: string;
      },
      NodeRuntimeError
    >;
  };
  readonly store: HarnessChangeStore;
};

type PreviewResult = HarnessInstallPreviewResult | HarnessUpdatePreviewResult;
type ConfirmResult = HarnessInstallConfirmResult | HarnessUpdateConfirmResult;

type Parser<TValue> = { readonly parse: (value: unknown) => TValue };

/** An answer the Node builds must match its own result schema. */
const parsedAnswer = <TValue>(
  schema: Parser<TValue>,
  value: unknown,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The Node built a CLI install answer its own schema rejects.",
      ),
    try: () => schema.parse(value),
  });

const PREVIEW: Record<
  ChangeKind,
  {
    readonly method: PreviewResult["method"];
    readonly schema: Parser<PreviewResult>;
  }
> = {
  install: {
    method: "harness.install.preview",
    schema: harnessInstallPreviewResultSchema,
  },
  update: {
    method: "harness.update.preview",
    schema: harnessUpdatePreviewResultSchema,
  },
};

const CONFIRM_SCHEMA: Record<ChangeKind, Parser<ConfirmResult>> = {
  install: harnessInstallConfirmResultSchema,
  update: harnessUpdateConfirmResultSchema,
};

type PreviewRequest = {
  readonly kind: ChangeKind;
  /** Set when the Node previews on its own: its plan runs no install script. */
  readonly mode?: ChangeMode;
  readonly parameters: HarnessInstallPreviewParameters;
};

/**
 * What an install or update would do now: the exact release, folder and
 * command bound to a short-lived proof, or why there is nothing to confirm.
 */
export const previewChange = Effect.fn("HarnessChange.preview")(function* (
  services: HarnessChangeServices,
  actorId: string,
  change: PreviewRequest,
): Effect.fn.Return<PreviewResult, NodeRuntimeError> {
  const { kind, mode = "person", parameters } = change;
  const outcome = yield* planChange(services, {
    executor: parameters.executor,
    kind,
    mode,
  });
  const { method, schema } = PREVIEW[kind];
  const common = { actorId, ...parameters, method };
  if (outcome.state === "blocked")
    return yield* parsedAnswer(schema, { ...common, ...outcome });
  const inputDigest = changeDigest(actorId, change, outcome.plan);
  const issued = yield* services.previews.issue({
    actorId,
    commandId: parameters.commandId,
    inputDigest,
  });
  return yield* parsedAnswer(schema, {
    ...common,
    ...issued,
    inputDigest,
    plan: outcome.plan,
    state: "ready",
  });
});

const decodeStored = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      approval: Schema.Unknown,
      installed: Schema.Struct({
        binary: Schema.String,
        version: Schema.String,
      }),
    }),
  ),
);

const resultOf = (
  kind: ChangeKind,
  parameters: HarnessInstallConfirmParameters,
  persisted: PersistedCommandResult,
): Effect.Effect<ConfirmResult, NodeRuntimeError> =>
  decodeStored(persisted.resultJson).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The stored CLI install receipt could not be read.",
      ),
    ),
    Effect.flatMap((stored) =>
      parsedAnswer(CONFIRM_SCHEMA[kind], {
        actorId: persisted.actorId,
        approval: stored.approval,
        commandId: parameters.commandId,
        delivery: persisted.duplicate ? "duplicate" : "new",
        executor: parameters.executor,
        inputDigest: parameters.inputDigest,
        installed: stored.installed,
        method: CHANGE_METHOD[kind],
        receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
      }),
    ),
  );

const changedSincePreview = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The CLI, its folder or the eligible release changed since the preview; preview again.",
  );

const notStarted = (version: string) =>
  makeNodeRuntimeError(
    "outcome_unknown",
    `npm finished, but the CLI does not report ${version}; preview again to see what is installed now.`,
  );

/** The plan a confirmation still finds, when the person saw that same plan. */
const unchangedPlan = (
  services: HarnessChangeServices,
  actorId: string,
  change: ChangeRequest,
) =>
  planChange(services, {
    executor: change.parameters.executor,
    kind: change.kind,
    mode: change.mode ?? "person",
  }).pipe(
    Effect.flatMap((outcome) =>
      outcome.state === "ready" &&
      changeDigest(actorId, change, outcome.plan) ===
        change.parameters.inputDigest
        ? Effect.succeed(outcome.plan)
        : Effect.fail(changedSincePreview()),
    ),
  );

/** Installs the planned release and returns the binary that now answers with it. */
const runPlan = Effect.fn("HarnessChange.run")(function* (
  services: HarnessChangeServices,
  actorId: string,
  change: ChangeRequest,
) {
  const plan = yield* unchangedPlan(services, actorId, change);
  yield* services.installer.install({
    ...(change.mode === "unattended" ? { ignoreScripts: true } : {}),
    package: plan.package,
    prefix: plan.prefix,
    version: plan.version,
  });
  const { binary } = yield* services.vendorCli.detect(
    change.parameters.executor,
    { versionOnly: true },
  );
  if (!binary.found || binary.version !== plan.version)
    return yield* Effect.fail(notStarted(plan.version));
  return { binary: binary.path, version: plan.version };
});

/**
 * Confirms a preview. A command id that already holds a receipt replays it;
 * otherwise the proof must still be fresh and the plan unchanged. The Node
 * installs the release, checks that the CLI answers with it, approves the
 * binary and records one receipt for the whole change, holding the CLI's
 * one permit from the replay to the receipt.
 */
export const confirmChange = (
  services: HarnessChangeServices,
  actorId: string,
  change: ChangeRequest,
): Effect.Effect<ConfirmResult, NodeRuntimeError> =>
  services.installer.exclusive(change.parameters.executor)(
    confirmExclusive(services, actorId, change),
  );

const confirmExclusive = Effect.fn("HarnessChange.confirm")(function* (
  services: HarnessChangeServices,
  actorId: string,
  change: ChangeRequest,
): Effect.fn.Return<ConfirmResult, NodeRuntimeError> {
  const { kind, parameters } = change;
  const replayed = yield* services.store.replay(actorId, change);
  if (replayed !== undefined)
    return yield* resultOf(kind, parameters, replayed);
  yield* services.previews.claim({
    actorId,
    commandId: parameters.commandId,
    inputDigest: parameters.inputDigest,
    proof: parameters.proof,
  });
  const installed = yield* runPlan(services, actorId, change);
  const approval = yield* services.approve(
    parameters.commandId,
    parameters.executor,
  );
  const persisted = yield* services.store.commit({
    actorId,
    kind,
    parameters,
    resultJson: JSON.stringify({ approval, installed }),
  });
  return yield* resultOf(kind, parameters, persisted);
});
