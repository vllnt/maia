import type { InvocationContext } from "..";

const DAY = 86_400_000;

/**
 * The days a sign-in lasts, from the session's start to its expiry; none when
 * the Node gave no start or expiry, or they do not make a span.
 */
export const rememberDays = ({
  expiresAt,
  issuedAt,
}: InvocationContext): number | undefined => {
  if (expiresAt === undefined || issuedAt === undefined) return undefined;
  const span = Date.parse(expiresAt) - Date.parse(issuedAt);
  return Number.isNaN(span) || span <= 0 ? undefined : Math.round(span / DAY);
};

/** What the Keep me signed in switch tells the person, for its state. */
export const rememberText = (on: boolean, days?: number): string => {
  if (!on)
    return "Your sign-in stays in this tab and ends when you close it. Turn on to stay signed in until it expires.";
  const until =
    days === undefined ? "" : ` (${String(days)} day${days === 1 ? "" : "s"})`;
  return `Your sign-in stays in this browser until it expires${until}. Turn off on a shared computer.`;
};
