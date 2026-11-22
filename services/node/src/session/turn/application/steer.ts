import type { LocalNodeRequestPayload } from "@maiaos/protocol";

import { canonicalJson, hash } from "../../../canonical-json/index.js";

type SteerConfirmation = Extract<
  LocalNodeRequestPayload,
  { readonly method: "turn.steer.confirm" }
>["parameters"];

/** What a steer preview names: the turn, the new input and the Session revision. */
export type SteerBinding = Omit<
  SteerConfirmation,
  "inputDigest" | "proof" | "validUntil"
>;

/** A preview stays valid this long; a person confirms within it. */
export const STEER_PREVIEW_TTL_MS = 30_000;

/**
 * What a preview binds: the operation, the actor, the command, the turn, the
 * new input, the Session revision and the path the executor takes, so a
 * confirmation holds for the steer the person read and no other.
 */
export const steerDigest = (
  actorId: string,
  bound: SteerBinding,
  path: string,
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: bound.commandId,
      expectedRevision: bound.expectedRevision,
      input: bound.input,
      method: "turn.steer.confirm",
      path,
      turnId: bound.turnId,
    }),
  );

/** What a proof seals: the digest and the instant the preview expires. */
export const steerProofBinding = (digest: string, validUntil: string): string =>
  `${digest}\n${validUntil}`;
