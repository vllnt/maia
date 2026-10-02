import { Context, Effect, Random } from "effect";

/** The source of the renderer's request, command and subscription IDs. */
export type IdGeneratorService = {
  /** A version 4 UUID in its canonical hyphenated form. */
  readonly uuid: Effect.Effect<string>;
};

const UUID_HEX_DIGITS = 32;
const VERSION_DIGIT_INDEX = 12;
const VARIANT_DIGIT_INDEX = 16;

/** Version 4 and the RFC 9562 variant (8, 9, a or b) at their fixed digits. */
const uuidDigit = (index: number, digit: number): number => {
  if (index === VERSION_DIGIT_INDEX) return 4;
  if (index === VARIANT_DIGIT_INDEX) return 8 + (digit % 4);
  return digit;
};

const hyphenated = (hex: string): string =>
  [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");

const randomUuid: Effect.Effect<string> = Effect.map(
  Effect.service(Random.Random),
  (random) =>
    hyphenated(
      Array.from({ length: UUID_HEX_DIGITS }, (_, index) =>
        uuidDigit(index, Math.floor(random.nextDoubleUnsafe() * 16)).toString(
          16,
        ),
      ).join(""),
    ),
);

/**
 * One identifier service for the renderer. The default draws from Effect's
 * `Random`, so `Random.withSeed` or a provided `IdGenerator` makes it
 * deterministic in tests. The IDs correlate requests and deduplicate
 * commands; they grant no authority, so a non-cryptographic source suffices.
 */
export class IdGenerator extends Context.Reference<IdGeneratorService>(
  "@maiaos/client/IdGenerator",
  { defaultValue: () => ({ uuid: randomUuid }) },
) {}

/** A fresh version 4 UUID from the current `IdGenerator`. */
export const nextUuid: Effect.Effect<string> = Effect.flatMap(
  Effect.service(IdGenerator),
  (generator) => generator.uuid,
);

/** `<prefix>_<32 hex digits>`, the form of the Node request and command IDs. */
export const nextCompactId = (prefix: string): Effect.Effect<string> =>
  Effect.map(nextUuid, (uuid) => `${prefix}_${uuid.replaceAll("-", "")}`);
