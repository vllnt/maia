import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_BITS = 48n;
const RANDOM_BITS = 80n;
const RANDOM_MASK = (1n << RANDOM_BITS) - 1n;
const MAX_TIME = (1n << TIME_BITS) - 1n;
const ID_PREFIX = "event_";
const ID_PATTERN = /^event_[0-7][0-9A-HJKMNP-TV-Z]{25}$/u;

export type EventIdState = {
  readonly milliseconds: bigint;
  readonly random: bigint;
};

const RADIX_32 = "0123456789abcdefghijklmnopqrstuv";

/** Crockford's alphabet in place of the radix-32 digit with the same value. */
const crockford = new Map(
  Array.from({ length: 32 }, (_, index) => [
    RADIX_32.charAt(index),
    ALPHABET.charAt(index),
  ]),
);

const encodeBase32 = (value: bigint): string =>
  value
    .toString(32)
    .padStart(26, "0")
    .replaceAll(/[g-v]/gu, (digit) => crockford.get(digit) ?? digit)
    .toUpperCase();

/** The time and random parts of an event ID, or undefined for other text. */
export const decodeEventId = (id: string): EventIdState | undefined => {
  if (!ID_PATTERN.test(id)) return undefined;
  const value = Array.from({ length: 26 }, (_, index) =>
    id.charAt(ID_PREFIX.length + index),
  ).reduce(
    (total, character) => (total << 5n) | BigInt(ALPHABET.indexOf(character)),
    0n,
  );
  return { milliseconds: value >> RANDOM_BITS, random: value & RANDOM_MASK };
};

export const encodeEventId = (state: EventIdState): string =>
  ID_PREFIX + encodeBase32((state.milliseconds << RANDOM_BITS) | state.random);

const freshRandom = (): bigint =>
  BigInt(`0x${randomBytes(10).toString("hex")}`);

/**
 * The next state after `previous` at `nowMilliseconds`: a new random part when
 * the clock moved on, otherwise the previous one plus one. A clock that steps
 * back keeps the previous time, so IDs never shrink. When the random part
 * would overflow, the time advances by one millisecond.
 */
export const nextEventIdState = (
  previous: EventIdState | undefined,
  nowMilliseconds: bigint,
  random: () => bigint = freshRandom,
): EventIdState => {
  if (previous === undefined || nowMilliseconds > previous.milliseconds) {
    return {
      milliseconds: nowMilliseconds > MAX_TIME ? MAX_TIME : nowMilliseconds,
      random: random(),
    };
  }
  return previous.random === RANDOM_MASK
    ? { milliseconds: previous.milliseconds + 1n, random: 0n }
    : {
        milliseconds: previous.milliseconds,
        random: previous.random + 1n,
      };
};
