import { Clock, Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  PREVIEW_TTL_MS,
  previewProofBinding,
  type PreviewProofs,
} from "../../session/preview-proof/index.js";

/** What a preview hands the person to confirm with: its digest, this Node's proof of it, and its expiry. */
export type Sealed = {
  readonly inputDigest: string;
  readonly proof: string;
  readonly validUntil: string;
};

/** Seals a preview's digest for `PREVIEW_TTL_MS` from now; nothing persists until a confirmation. */
export const sealPreview = (
  proofs: PreviewProofs,
  inputDigest: string,
): Effect.Effect<Sealed> =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const validUntil = new Date(now + PREVIEW_TTL_MS).toISOString();
      return {
        inputDigest,
        proof: proofs.seal(previewProofBinding(inputDigest, validUntil)),
        validUntil,
      };
    }),
  );

/** A confirmation carries a proof this Node minted for its digest, unexpired; else the refusal. */
export const requireSealed = (
  proofs: PreviewProofs,
  sealed: Sealed,
  refusal: () => NodeRuntimeError,
): Effect.Effect<void, NodeRuntimeError> =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      proofs.matches(
        previewProofBinding(sealed.inputDigest, sealed.validUntil),
        sealed.proof,
      ) && now < Date.parse(sealed.validUntil)
        ? Effect.void
        : Effect.fail(refusal()),
    ),
  );
