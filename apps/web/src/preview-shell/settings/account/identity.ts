import type { StatusTone } from "@maiaos/client-core/status-tone";

import type { InvocationContext, Pairing, PairingRole, PairingState } from "..";
import { formatInstant, relativeText } from "..";

/** The actor the Node gives a person signed in at the machine itself. */
const LOCAL_USER_ACTOR = "actor_local_user";

export type Identity = {
  readonly initial: string;
  /** What the person sees as "who": the Node reports an actor, not a name. */
  readonly label: string;
};

/**
 * The caller the Node reports. It names an actor and a principal, never a
 * display name or an email, so the label names the kind of caller.
 */
export const identityOf = ({
  actorId,
  principal,
}: InvocationContext): Identity => {
  const label = (() => {
    if (principal.displayName !== undefined) return principal.displayName;
    if (actorId === LOCAL_USER_ACTOR) return "Local user";
    if (principal.kind === "machine") return "Execution Node";
    if (principal.kind === "session") return "Session credential";
    return "Client";
  })();
  return { initial: label.slice(0, 1), label };
};

/** The pairing that issued the caller's credential: the one whose client is the principal. */
export const pairingOfCaller = (
  { principal }: InvocationContext,
  pairings: readonly Pairing[],
): Pairing | undefined =>
  principal.kind === "client"
    ? pairings.find(({ clientId }) => clientId === principal.id)
    : undefined;

export const ROLE_LABEL: Readonly<Record<PairingRole, string>> = {
  operator: "Operator",
  reader: "Reader",
};

export const PAIRING_STATE: Readonly<
  Record<PairingState, { readonly label: string; readonly tone: StatusTone }>
> = {
  active: { label: "Active", tone: "ok" },
  expired: { label: "Expired", tone: "off" },
  pending: { label: "Waiting for a device", tone: "needs-you" },
  revoked: { label: "Revoked", tone: "broken" },
};

/** When a pairing's code or credential runs out, in the words of its state. */
export const pairingExpiry = (
  { expiresAt, state }: Pairing,
  now: number,
): string => {
  if (state === "revoked") return "Revoked";
  const when = relativeText(expiresAt, now);
  if (when === undefined) return "Expiry unknown";
  if (state === "expired") return `Expired ${when}`;
  return `${state === "pending" ? "Code expires" : "Expires"} ${when}`;
};

/** The devices the list shows before it folds the rest. */
export const SHOWN_DEVICES = 5;

export type DeviceList = {
  /** The rest, newest first: the older ones past `SHOWN_DEVICES`, and every expired or revoked one. */
  readonly folded: readonly Pairing[];
  /** This browser first, then the newest that can still sign in: at most `SHOWN_DEVICES`. */
  readonly shown: readonly Pairing[];
};

const pairedAt = ({ createdAt }: Pairing): number => {
  const at = Date.parse(createdAt);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/** The paired devices as the list shows them: the ones that can sign in, in view; the rest, folded. */
export const deviceListOf = (
  pairings: readonly Pairing[],
  caller?: Pairing,
): DeviceList => {
  const newest = pairings.toSorted((a, b) => pairedAt(b) - pairedAt(a));
  const usable = newest.filter(
    (pairing) =>
      pairing !== caller &&
      (pairing.state === "active" || pairing.state === "pending"),
  );
  const shown = [...(caller === undefined ? [] : [caller]), ...usable].slice(
    0,
    SHOWN_DEVICES,
  );
  return {
    folded: newest.filter((pairing) => !shown.includes(pairing)),
    shown,
  };
};

/**
 * A device's name. The Node gives no browser, system, label or last-seen
 * time for a pairing, so a device reads by when it signed in.
 */
export const deviceNameOf = (pairing: Pairing, caller?: Pairing): string => {
  if (pairing === caller) return "This browser";
  return pairing.clientId === undefined
    ? "Pairing code, not used yet"
    : `Signed in ${formatInstant(pairing.createdAt)}`;
};

export type SessionView = {
  readonly expires?: string;
  readonly issued?: string;
  /** `unreported` when the Node gave no expiry: the session is live, its end unknown. */
  readonly state: "active" | "expired" | "unreported";
  /** `in 11h` or `2h ago`, from the clock. */
  readonly when?: string;
};

/** The browser session as the Node's context carries it. */
export const sessionOf = (
  { expiresAt, issuedAt }: InvocationContext,
  now: number,
): SessionView => {
  const common = issuedAt === undefined ? {} : { issued: issuedAt };
  if (expiresAt === undefined) return { ...common, state: "unreported" };
  const end = Date.parse(expiresAt);
  const when = relativeText(expiresAt, now);
  return {
    ...common,
    expires: expiresAt,
    state: !Number.isNaN(end) && end <= now ? "expired" : "active",
    ...(when === undefined ? {} : { when }),
  };
};
