import { createHash } from "node:crypto";

import { Clock, Effect, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { issuePreviewProof } from "../../runtime/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";
import type { DiscoveryServices } from "../sessions/index.js";
import type { PreviewKind, StoredPreview } from "../storage/index.js";

/** Long enough for a person to read a preview and run `maia session adopt --confirm-stdin`. */
const PREVIEW_TTL_MILLISECONDS = 15 * 60 * 1000;

const recordSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);

const corrupt = () =>
  makeNodeRuntimeError("storage_corrupt", "The stored preview is invalid.");

export const iso = (milliseconds: number): string =>
  new Date(milliseconds).toISOString();

/** `sha256:` over the canonical JSON of what a confirmation commits. */
export const inputDigest = (binding: unknown): string =>
  `sha256:${createHash("sha256").update(JSON.stringify(binding)).digest("hex")}`;

/** The preview's clock fields and an opaque ID naming it. */
export const issuePreview = Effect.fn("Discovery.issuePreview")(function* (
  kind: PreviewKind,
) {
  const now = yield* Clock.currentTimeMillis;
  return {
    expiresAt: iso(now + PREVIEW_TTL_MILLISECONDS),
    issuedAt: iso(now),
    now,
    previewId: `${kind}_${yield* issuePreviewProof}`,
  };
});

/**
 * Keeps a preview without its ID, which stays with the caller alone. A
 * `requestIdentity` keeps the request as the caller sent it, apart from the
 * values the Node resolved into the preview, so a retry compares like with like.
 */
export const storePreview = (
  services: DiscoveryServices,
  input: {
    readonly actorId: string;
    readonly kind: PreviewKind;
    readonly preview: {
      readonly commandId: string;
      readonly expiresAt: string;
      readonly previewId: string;
    };
    readonly requestIdentity?: unknown;
  },
) => {
  const { previewId, ...stored } = input.preview;
  return services.database.storeDiscoveryPreview({
    actorId: input.actorId,
    commandId: stored.commandId,
    expiresAt: stored.expiresAt,
    kind: input.kind,
    previewId,
    previewJson: JSON.stringify({
      ...stored,
      ...(input.requestIdentity === undefined
        ? {}
        : { requestIdentity: input.requestIdentity }),
    }),
  });
};

const decodeStoredWithIdentity = <TPreview>(
  previewJson: string,
  parse: (value: unknown) => TPreview,
  previewId: string,
): Effect.Effect<
  { readonly preview: TPreview; readonly requestIdentity: unknown },
  NodeRuntimeError
> =>
  Schema.decodeUnknownEffect(recordSchema)(previewJson).pipe(
    Effect.mapError(corrupt),
    Effect.map(({ requestIdentity, ...json }) => ({
      preview: parse({ ...json, previewId }),
      requestIdentity,
    })),
  );

const decodeStored = <TPreview>(
  previewJson: string,
  parse: (value: unknown) => TPreview,
  previewId: string,
): Effect.Effect<TPreview, NodeRuntimeError> =>
  decodeStoredWithIdentity(previewJson, parse, previewId).pipe(
    Effect.map(({ preview }) => preview),
  );

/** A stored preview of the caller's, decoded with its ID put back. */
export const readStoredPreview = Effect.fn("Discovery.readStoredPreview")(
  function* <TPreview>(
    services: DiscoveryServices,
    request: {
      readonly actorId: string;
      readonly kind: PreviewKind;
      readonly parse: (value: unknown) => TPreview;
      readonly previewId: string;
    },
  ) {
    const stored = yield* services.database.readDiscoveryPreview(
      request.kind,
      request.previewId,
    );
    if (stored?.actorId !== request.actorId)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "No preview has this ID for you; preview again.",
        ),
      );
    return {
      preview: yield* decodeStored(
        stored.previewJson,
        request.parse,
        request.previewId,
      ),
      state: stored.state,
    };
  },
);

const commandConflict = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The command identifier was already used for different input.",
  );

/** A command's stored preview that may replay; an unknown or expired one previews anew. */
const replayable = (
  stored: StoredPreview | undefined,
  actorId: string,
  now: number,
): Effect.Effect<StoredPreview | undefined, NodeRuntimeError> => {
  if (stored === undefined) return Effect.succeed(stored);
  if (stored.actorId !== actorId) return Effect.fail(commandConflict());
  if (stored.state === "confirmed")
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_conflict",
        "This preview command was already confirmed; preview again with a new command ID.",
      ),
    );
  return Effect.succeed(
    now < Date.parse(stored.expiresAt) ? stored : undefined,
  );
};

type ReplayRequest<TPreview> = {
  readonly actorId: string;
  readonly commandId: string;
  readonly issued: { readonly now: number; readonly previewId: string };
  readonly kind: PreviewKind;
  /** Whether the retry repeats the request; the identity is what `storePreview` kept. */
  readonly matches: (preview: TPreview, requestIdentity: unknown) => boolean;
  readonly parse: (value: unknown) => TPreview;
};

const reissue = Effect.fn("Discovery.reissuePreview")(function* <TPreview>(
  services: DiscoveryServices,
  request: ReplayRequest<TPreview>,
  stored: StoredPreview,
) {
  const { preview, requestIdentity } = yield* decodeStoredWithIdentity(
    stored.previewJson,
    request.parse,
    request.issued.previewId,
  );
  if (!request.matches(preview, requestIdentity))
    return yield* Effect.fail(commandConflict());
  yield* services.database.reissueDiscoveryPreview({
    actorId: request.actorId,
    commandId: request.commandId,
    kind: request.kind,
    previewId: request.issued.previewId,
    replacedDigest: stored.previewDigest,
  });
  return preview;
});

/**
 * A retried preview command answers with its stored, unexpired preview under
 * a fresh ID (the earlier ID stops confirming); of overlapping retries the
 * first answers and the others conflict. The same command ID with other
 * input, another actor or an already confirmed preview conflicts.
 */
export const replayStoredPreview = <TPreview>(
  services: DiscoveryServices,
  request: ReplayRequest<TPreview>,
): Effect.Effect<TPreview | undefined, NodeRuntimeError> =>
  services.database
    .readDiscoveryPreviewByCommand(request.kind, request.commandId)
    .pipe(
      Effect.flatMap((stored) =>
        replayable(stored, request.actorId, request.issued.now),
      ),
      Effect.flatMap((stored) =>
        stored === undefined
          ? Effect.undefined
          : reissue(services, request, stored),
      ),
    );

/**
 * A command ID's earlier preview, if it has not expired, binds the caller and
 * the input: another actor or other input conflicts. It checks without
 * reissuing, so a path that answers without a new preview still honors the
 * binding.
 */
export const requireCommandBinding = <TPreview>(
  services: DiscoveryServices,
  request: ReplayRequest<TPreview>,
): Effect.Effect<void, NodeRuntimeError> =>
  services.database
    .readDiscoveryPreviewByCommand(request.kind, request.commandId)
    .pipe(
      Effect.flatMap((stored) => {
        if (stored === undefined) return Effect.void;
        if (stored.actorId !== request.actorId)
          return Effect.fail(commandConflict());
        if (request.issued.now >= Date.parse(stored.expiresAt))
          return Effect.void;
        return decodeStoredWithIdentity(
          stored.previewJson,
          request.parse,
          request.issued.previewId,
        ).pipe(
          Effect.filterOrFail(
            ({ preview, requestIdentity }) =>
              request.matches(preview, requestIdentity),
            commandConflict,
          ),
          Effect.asVoid,
        );
      }),
    );

export const requireUnexpired = Effect.fn("Discovery.requireUnexpired")(
  function* (expiresAt: string) {
    const now = yield* Clock.currentTimeMillis;
    if (now >= Date.parse(expiresAt))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The preview expired; preview again.",
        ),
      );
    return now;
  },
);

/** The confirmation result stored with the receipt, as a new or replayed answer. */
export const confirmationOf = <TResult>(
  persisted: PersistedCommandResult,
  input: {
    readonly commandId: string;
    readonly method: string;
    readonly parse: (value: unknown) => TResult;
  },
): Effect.Effect<TResult, NodeRuntimeError> =>
  Schema.decodeUnknownEffect(recordSchema)(persisted.resultJson).pipe(
    Effect.map((stored) =>
      input.parse({
        ...stored,
        delivery: persisted.duplicate ? "duplicate" : "new",
        method: input.method,
        receipt: commandReceiptFromPersisted(input.commandId, persisted),
      }),
    ),
    Effect.mapError(corrupt),
  );

/** A confirmed preview replays its receipt instead of committing again. */
export const replayConfirmation = <TResult>(
  services: DiscoveryServices,
  input: {
    readonly actorId: string;
    readonly commandId: string;
    readonly inputDigest: string;
    readonly method: string;
    readonly parse: (value: unknown) => TResult;
  },
): Effect.Effect<TResult | undefined, NodeRuntimeError> =>
  services.database
    .findDiscoveryCommand({
      actorId: input.actorId,
      commandId: input.commandId,
      method: input.method,
      requestDigest: input.inputDigest.slice("sha256:".length),
    })
    .pipe(
      Effect.flatMap((persisted) =>
        persisted === undefined
          ? Effect.undefined
          : confirmationOf(persisted, input),
      ),
    );
