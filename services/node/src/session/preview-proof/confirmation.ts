import type { Session } from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { PreviewProofs } from "./proof.js";

/** A preview stays valid this long; a person confirms within it. */
export const PREVIEW_TTL_MS = 30_000;

/**
 * What a proof seals: the digest and the instant the preview expires, and
 * `bound`, state the preview saw that the digest does not carry.
 */
export const previewProofBinding = (
  digest: string,
  validUntil: string,
  bound?: string,
): string =>
  bound === undefined
    ? `${digest}\n${validUntil}`
    : `${digest}\n${validUntil}\n${bound}`;

/** The instant a preview minted now stops being confirmable. */
export const previewDeadline = Effect.map(Clock.currentTimeMillis, (now) =>
  new Date(now + PREVIEW_TTL_MS).toISOString(),
);

export const previewConflict = (message: string, retryable: boolean) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", message, retryable));

type MintedPreview = {
  readonly inputDigest: string;
  readonly proof: string;
  readonly validUntil: string;
};

type PreviewConfirmation = MintedPreview & {
  readonly expectedRevision: string;
};

/** What a confirmation needs of the Node's database: the proofs its previews minted. */
export type ProofServices = {
  readonly database: { readonly previewProofs: PreviewProofs };
};

/** Whether this Node's preview minted the proof for this digest, expiry and bound state. */
const isMinted = (
  services: ProofServices,
  input: {
    readonly bound?: string;
    readonly digest: string;
    readonly parameters: MintedPreview;
  },
): boolean =>
  input.parameters.inputDigest === input.digest &&
  services.database.previewProofs.matches(
    previewProofBinding(input.digest, input.parameters.validUntil, input.bound),
    input.parameters.proof,
  );

/** A new confirmation carries what this Node's preview minted for this actor, within its expiry. */
export const requireMintedPreview = Effect.fn("Session.requireMintedPreview")(
  function* (
    services: ProofServices,
    input: {
      /** State the preview saw that the digest does not carry, which a change since voids. */
      readonly bound?: string;
      readonly digest: string;
      readonly operation:
        "delegation" | "fork" | "rewind" | "setup" | "spawn" | "switch";
      readonly parameters: MintedPreview;
    },
  ) {
    if (
      !isMinted(services, input) ||
      (yield* Clock.currentTimeMillis) >=
        Date.parse(input.parameters.validUntil)
    )
      return yield* previewConflict(
        `The ${input.operation} confirmation no longer matches its preview or has expired.`,
        false,
      );
  },
);

/** A new confirmation also sees the Session at the revision its preview saw. */
export const requireConfirmation = Effect.fn("Session.requireConfirmation")(
  function* (
    services: ProofServices,
    source: Session,
    input: {
      readonly bound?: string;
      readonly digest: string;
      readonly operation: "fork" | "rewind" | "setup" | "switch";
      readonly parameters: PreviewConfirmation;
    },
  ) {
    yield* requireMintedPreview(services, input);
    if (source.revision !== input.parameters.expectedRevision)
      return yield* previewConflict(
        `The Session changed since the ${input.operation} preview.`,
        true,
      );
  },
);
