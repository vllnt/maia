import type { LocalNodeRequestPayload, Session } from "@maiaos/protocol";

import { canonicalJson, hash } from "../../canonical-json/index.js";

type SwitchConfirmation = Extract<
  LocalNodeRequestPayload,
  { readonly method: "session.switch.confirm" }
>["parameters"];

export type SwitchTarget = SwitchConfirmation["target"];

/** A preview stays valid this long; a person confirms within it. */
export const SWITCH_PREVIEW_TTL_MS = 30_000;

/** The binding a successor Session takes; a missing account is the Node's pick among the executor's accounts. */
export type SwitchedExecutor = Omit<
  NonNullable<Session["executor"]>,
  "connectionId"
> & { readonly connectionId?: string };

/**
 * The successor's binding: the target laid over the source's own. A new
 * executor drops the old account and model, which the old executor served. A
 * model stays with the account that served it, and an effort stays with the
 * executor whose levels it names.
 */
export const switchedExecutor = (
  source: NonNullable<Session["executor"]>,
  target: SwitchTarget,
): SwitchedExecutor => {
  const kind = target.executor ?? source.kind;
  const sameKind = kind === source.kind;
  const connectionId =
    target.connectionId ?? (sameKind ? source.connectionId : undefined);
  const model =
    target.model ??
    (connectionId === source.connectionId ? source.model : undefined);
  return {
    kind,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(sameKind && source.effort !== undefined
      ? { effort: source.effort }
      : {}),
    ...(model === undefined ? {} : { model }),
  };
};

/** Whether the successor would run where the source runs, on the same executor, account and model. */
export const isSameBinding = (
  source: NonNullable<Session["executor"]>,
  next: SwitchedExecutor,
): boolean =>
  next.kind === source.kind &&
  next.connectionId === source.connectionId &&
  next.model === source.model;

/** What a preview binds: the operation, the actor, the command, the Session at its revision and the target. */
export const switchDigest = (
  actorId: string,
  input: Omit<SwitchConfirmation, "inputDigest" | "proof" | "validUntil">,
): string =>
  hash(
    canonicalJson({
      actorId,
      commandId: input.commandId,
      expectedRevision: input.expectedRevision,
      method: "session.switch.confirm",
      sessionId: input.sessionId,
      target: input.target,
    }),
  );

/** What a proof seals: the digest and the instant the preview expires. */
export const switchProofBinding = (
  digest: string,
  validUntil: string,
): string => `${digest}\n${validUntil}`;
