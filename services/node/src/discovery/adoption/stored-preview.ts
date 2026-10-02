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
import type { PreviewKind } from "../storage/index.js";

/** Long enough for a person to read a preview and run `maia import apply`. */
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

/** Keeps a preview without its ID, which stays with the caller alone. */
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
  },
) => {
  const { previewId, ...stored } = input.preview;
  return services.database.storeDiscoveryPreview({
    actorId: input.actorId,
    commandId: stored.commandId,
    expiresAt: stored.expiresAt,
    kind: input.kind,
    previewId,
    previewJson: JSON.stringify(stored),
  });
};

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
    const json = yield* Schema.decodeUnknownEffect(recordSchema)(
      stored.previewJson,
    ).pipe(Effect.mapError(corrupt));
    return {
      preview: request.parse({ ...json, previewId: request.previewId }),
      state: stored.state,
    };
  },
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
