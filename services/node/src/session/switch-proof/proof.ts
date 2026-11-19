import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Seals what a Session switch preview binds and checks it again at the confirmation. */
export type SwitchProofs = {
  readonly matches: (binding: string, proof: string) => boolean;
  readonly seal: (binding: string) => string;
};

const sealed = (key: Uint8Array, binding: string): string =>
  createHmac("sha256", key).update(binding).digest("base64url");

/**
 * Each Node makes one set and never stores its key: nothing persists with a
 * preview, so a restart retires the open ones, and a second set would retire
 * the first's proofs.
 */
export const makeSwitchProofs = (
  key: Uint8Array = randomBytes(32),
): SwitchProofs => ({
  matches: (binding, proof) => {
    const expected = sealed(key, binding);
    return (
      proof.length === expected.length &&
      timingSafeEqual(Buffer.from(proof), Buffer.from(expected))
    );
  },
  seal: (binding) => sealed(key, binding),
});
