import { createHash } from "node:crypto";

import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
  Semaphore,
} from "effect";

// Module-local prototype: not a public protocol export or handler.
import type {
  TeamWorkspaceBootstrapApplyParameters,
  TeamWorkspaceBootstrapPreviewResult,
} from "../../../../packages/protocol/dist/team-workspace/contract.js";
import {
  teamWorkspaceBootstrapApplyParametersEffectSchema,
  teamWorkspaceBootstrapPreviewParametersEffectSchema,
} from "../../../../packages/protocol/dist/team-workspace/effect-schema.js";

import { BootstrapConfirmationReader } from "./bootstrap-confirmation-reader.js";

export class BootstrapPreviewError extends Error {
  readonly _tag = "BootstrapPreviewError";
  constructor(
    readonly code:
      | "bootstrap_already_completed"
      | "bootstrap_authority_unavailable"
      | "bootstrap_binding_mismatch"
      | "bootstrap_channel_invalid"
      | "bootstrap_integrity_failed"
      | "bootstrap_preview_expired"
      | "idempotency_conflict"
      | "invalid_parameters",
  ) {
    super(`Bootstrap preview rejected: ${code}.`);
  }
}

export type BootstrapPreview = TeamWorkspaceBootstrapPreviewResult;
type ReservedIds = Pick<
  BootstrapPreview,
  | "clientId"
  | "deviceId"
  | "nodeId"
  | "previewId"
  | "teamWorkspaceId"
  | "userId"
>;
export type BootstrapLauncherContext = {
  readonly nodeEpoch: string;
  readonly ownership: "inconsistent" | "owned" | "unowned";
  /** Opaque, metadata-stable identity of the exact OS owner and profile. Never returned. */
  readonly profileOwnerBinding: string;
};

/**
 * Trusted composition port, NOT a caller-supplied verification flag. Its future
 * launcher composition must revalidate OS/profile metadata and durable ownership
 * on every read, and reserve Node IDs. The staged metadata adapter is not wired
 * into startup; no live launcher or bearer fallback exists.
 */
export class BootstrapLauncherAuthority extends Context.Service<
  BootstrapLauncherAuthority,
  {
    readonly read: Effect.Effect<
      BootstrapLauncherContext,
      BootstrapPreviewError
    >;
    readonly reserveIds: Effect.Effect<ReservedIds, BootstrapPreviewError>;
  }
>()("@maiaos/node/team-workspace/BootstrapLauncherAuthority") {}

const previewTtlMs = 120_000;
const reject = (code: BootstrapPreviewError["code"]) =>
  Effect.fail(new BootstrapPreviewError(code));
const identifier = Schema.String.check(
  Schema.isLengthBetween(1, 128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);
const reservedSchema = Schema.Struct({
  clientId: identifier,
  deviceId: identifier,
  nodeId: identifier,
  previewId: identifier,
  teamWorkspaceId: identifier,
  userId: identifier,
});
const contextSchema = Schema.Struct({
  nodeEpoch: identifier,
  ownership: Schema.Literals(["unowned", "owned", "inconsistent"]),
  profileOwnerBinding: Schema.String.check(Schema.isLengthBetween(1, 4096)),
});
const strict = { onExcessProperty: "error", reportInput: false } as const;

export class BootstrapPreviewService extends Context.Service<
  BootstrapPreviewService,
  {
    readonly consume: (
      input: unknown,
    ) => Effect.Effect<
      BootstrapPrepared,
      BootstrapPreviewError,
      BootstrapConfirmationReader
    >;
    readonly preview: (
      input: unknown,
    ) => Effect.Effect<BootstrapPreview, BootstrapPreviewError>;
  }
>()("@maiaos/node/team-workspace/BootstrapPreviewService") {
  static readonly layer = Layer.effect(
    BootstrapPreviewService,
    Effect.gen(function* () {
      const authority = yield* BootstrapLauncherAuthority;
      const initial = yield* authority.read.pipe(
        Effect.timeoutOrElse({
          duration: previewTtlMs,
          orElse: () => reject("bootstrap_authority_unavailable"),
        }),
        Effect.flatMap(Schema.decodeUnknownEffect(contextSchema, strict)),
        Effect.mapError(
          () => new BootstrapPreviewError("bootstrap_authority_unavailable"),
        ),
      );
      const pending = yield* Ref.make(undefined as Pending | undefined);
      const invalidated = yield* Ref.make(false);
      const permit = yield* Semaphore.make(1);
      yield* Effect.addFinalizer(() =>
        Ref.set(pending, undefined).pipe(
          Effect.andThen(Ref.set(invalidated, true)),
        ),
      );
      const state = { authority, initial, invalidated, pending };
      return previewOperations(state, permit);
    }),
  );
}

const previewOperations = (state: State, permit: Semaphore.Semaphore) =>
  BootstrapPreviewService.of({
    consume: (input) =>
      consume(state, input).pipe(
        permit.withPermitsIfAvailable(1),
        Effect.flatMap(
          Option.match({
            onNone: () => reject("idempotency_conflict"),
            onSome: Effect.succeed,
          }),
        ),
      ),
    preview: (input) =>
      preview(state, input).pipe(
        Effect.timeoutOrElse({
          duration: previewTtlMs,
          orElse: () => reject("bootstrap_preview_expired"),
        }),
        permit.withPermitsIfAvailable(1),
        Effect.flatMap(
          Option.match({
            onNone: () => reject("idempotency_conflict"),
            onSome: Effect.succeed,
          }),
        ),
      ),
  });

/** Prepared data: a future commit must CAS revision zero and revalidate the same owner state. */
export type BootstrapPrepared = {
  readonly intent: TeamWorkspaceBootstrapApplyParameters;
  readonly preview: BootstrapPreview;
};
const checkExpiry = Effect.fnUntraced(function* (pending: Pending) {
  const now = yield* Clock.currentTimeMillis;
  if (now < pending.issuedAt || now >= pending.expiresAt)
    return yield* reject("bootstrap_preview_expired");
  return pending.expiresAt - now;
});
const bindApply = Effect.fnUntraced(function* (
  pending: Pending,
  input: unknown,
) {
  const intent = yield* Schema.decodeUnknownEffect(
    teamWorkspaceBootstrapApplyParametersEffectSchema,
    strict,
  )(input).pipe(
    Effect.mapError(() => new BootstrapPreviewError("invalid_parameters")),
  );
  if (
    Object.entries(pending.intent).some(
      ([key, value]) => intent[key as keyof typeof intent] !== value,
    ) ||
    intent.previewId !== pending.result.previewId ||
    intent.inputDigest !== pending.result.inputDigest
  )
    return yield* reject("bootstrap_binding_mismatch");
  return intent;
});
const prepare = Effect.fnUntraced(function* (state: State, input: unknown) {
  const pending = yield* Ref.get(state.pending);
  if (!pending || (yield* Ref.get(state.invalidated)))
    return yield* reject("bootstrap_binding_mismatch");
  yield* Ref.set(state.pending, undefined);
  const intent = yield* bindApply(pending, input);
  const remaining = yield* checkExpiry(pending);
  return yield* Effect.gen(function* () {
    yield* checkAuthority(state);
    yield* checkExpiry(pending);
    const reader = yield* BootstrapConfirmationReader;
    yield* reader
      .read(pending.result)
      .pipe(Effect.mapError((error) => new BootstrapPreviewError(error.code)));
    yield* checkExpiry(pending);
    yield* checkAuthority(state);
    yield* checkExpiry(pending);
    return { intent: { ...intent }, preview: { ...pending.result } };
  }).pipe(
    Effect.timeoutOrElse({
      duration: remaining,
      orElse: () => reject("bootstrap_preview_expired"),
    }),
  );
});
const consume = (state: State, input: unknown) =>
  prepare(state, input).pipe(Effect.ensuring(invalidate(state)));

type Intent = typeof teamWorkspaceBootstrapPreviewParametersEffectSchema.Type;
type Pending = {
  readonly expiresAt: number;
  readonly intent: Intent;
  readonly issuedAt: number;
  readonly result: BootstrapPreview;
};
type State = {
  readonly authority: BootstrapLauncherAuthority["Service"];
  readonly initial: BootstrapLauncherContext;
  readonly invalidated: Ref.Ref<boolean>;
  readonly pending: Ref.Ref<Pending | undefined>;
};
const invalidate = (state: State) =>
  Ref.set(state.pending, undefined).pipe(
    Effect.andThen(Ref.set(state.invalidated, true)),
  );
const checkAuthority = Effect.fnUntraced(function* (state: State) {
  const { authority, initial, invalidated } = state;
  const current = yield* authority.read.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(contextSchema, strict)),
    Effect.mapError(
      () => new BootstrapPreviewError("bootstrap_authority_unavailable"),
    ),
    Effect.tapError(() => invalidate(state)),
  );
  if (current.ownership !== "unowned") {
    yield* invalidate(state);
    return yield* reject(
      current.ownership === "owned"
        ? "bootstrap_already_completed"
        : "bootstrap_integrity_failed",
    );
  }
  if (
    initial.ownership !== "unowned" ||
    current.nodeEpoch !== initial.nodeEpoch ||
    current.profileOwnerBinding !== initial.profileOwnerBinding ||
    (yield* Ref.get(invalidated))
  ) {
    yield* invalidate(state);
    return yield* reject("bootstrap_binding_mismatch");
  }
  return current;
});
const admit = Effect.fnUntraced(function* (
  state: State,
  input: unknown,
  now: number,
) {
  const { pending } = state;
  const live = yield* Ref.get(pending);
  if (live !== undefined && (now < live.issuedAt || now >= live.expiresAt))
    yield* Ref.set(pending, undefined);
  const intent = yield* Schema.decodeUnknownEffect(
    teamWorkspaceBootstrapPreviewParametersEffectSchema,
    strict,
  )(input).pipe(
    Effect.mapError(() => new BootstrapPreviewError("invalid_parameters")),
  );
  if (yield* Ref.get(pending)) return yield* reject("idempotency_conflict");
  return { intent, now };
});
const reserve = (state: State) =>
  state.authority.reserveIds.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(reservedSchema, strict)),
    Effect.mapError(
      () => new BootstrapPreviewError("bootstrap_integrity_failed"),
    ),
  );
const digest = (
  intent: Intent,
  ids: ReservedIds,
  current: BootstrapLauncherContext,
) => {
  // v1 canonical UTF-8 JSON: these flat keys are lexicographically ordered.
  const canonical = {
    clientId: ids.clientId,
    commandId: intent.commandId,
    deviceId: ids.deviceId,
    expectedBootstrapRevision: intent.expectedBootstrapRevision,
    method: "team-workspace.bootstrap.apply",
    nodeEpoch: current.nodeEpoch,
    nodeId: ids.nodeId,
    ownerDisplayName: intent.ownerDisplayName,
    previewId: ids.previewId,
    schemaVersion: intent.schemaVersion,
    teamWorkspaceId: ids.teamWorkspaceId,
    userId: ids.userId,
    workspaceName: intent.workspaceName,
  };
  return Effect.sync(
    () =>
      `sha256:${createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex")}`,
  );
};
const preview = Effect.fn("BootstrapPreviewService.preview")(function* (
  state: State,
  input: unknown,
) {
  const now = yield* Clock.currentTimeMillis;
  const current = yield* checkAuthority(state);
  const { intent } = yield* admit(state, input, now);
  const ids = yield* reserve(state);
  if (new Set(Object.values(ids)).size !== 6)
    return yield* reject("bootstrap_integrity_failed");
  yield* checkAuthority(state);
  const inputDigest = yield* digest(intent, ids, current);
  const expiresAt = now + previewTtlMs;
  const result = toResult({ current, ids, inputDigest, intent, now });
  const pending = { expiresAt, intent, issuedAt: now, result };
  yield* checkExpiry(pending);
  yield* Ref.set(state.pending, pending);
  return { ...result };
});
const toResult = ({
  current,
  ids,
  inputDigest,
  intent,
  now,
}: {
  readonly current: BootstrapLauncherContext;
  readonly ids: ReservedIds;
  readonly inputDigest: string;
  readonly intent: Intent;
  readonly now: number;
}): BootstrapPreview => {
  const expiresAt = now + previewTtlMs;
  const result = {
    ...ids,
    authoritySource: "local-os-profile-owner",
    commandId: intent.commandId,
    expectedBootstrapRevision: "0",
    expiresAt: new Date(expiresAt).toISOString(),
    inputDigest,
    issuedAt: new Date(now).toISOString(),
    method: "team-workspace.bootstrap.preview",
    nodeEpoch: current.nodeEpoch,
    releaseQualified: false,
    role: "owner",
    schemaVersion: 1,
  } satisfies BootstrapPreview;
  return result;
};
