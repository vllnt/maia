import type { LocalNodeRequestPayload } from "@maiaos/protocol";

import { canonicalJson, hash } from "../../../canonical-json/index.js";

type ForkConfirmation = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.fork.confirm" }
>["parameters"];

/** What a preview binds: the operation, the actor, the command, the Session at its revision, the turn, the checkpoint and any rerun of the turn. */
export const forkDigest = (
  actorId: string,
  input: Omit<ForkConfirmation, "inputDigest" | "proof" | "validUntil">,
): string =>
  hash(
    canonicalJson({
      actorId,
      ...(input.checkpoint === undefined
        ? {}
        : { checkpoint: input.checkpoint }),
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: "session.fork.confirm",
      ...(input.rerun === undefined ? {} : { rerun: input.rerun }),
      sessionId: input.sessionId,
      turnId: input.turnId,
    }),
  );

export type ForkRerun = NonNullable<ForkConfirmation["rerun"]>;

/** The label a rerunning fork carries: a retry, or an edit with a digest of its text, so the same command ID with other text is another create. */
export const rerunLabel = (rerun: ForkRerun): string =>
  rerun.text === undefined ? "retry" : `edit:${hash(rerun.text).slice(0, 16)}`;
