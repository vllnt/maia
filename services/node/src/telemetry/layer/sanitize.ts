import {
  MAX_ARRAY_ITEMS,
  MAX_OBJECT_ENTRIES,
  MAX_STRING_LENGTH,
  MAX_TOTAL_STRING_CHARACTERS,
  MAX_TOTAL_VALUES,
  MAX_VALUE_DEPTH,
  SENSITIVE_KEY,
} from "./limits.js";

export const truncate = (value: string): string =>
  value.length > MAX_STRING_LENGTH
    ? `${value.slice(0, MAX_STRING_LENGTH)}…`
    : value;

type SanitizationBudget = {
  remainingCharacters: number;
  remainingValues: number;
  truncations: number;
};

export const makeSanitizationBudget = (): SanitizationBudget => ({
  remainingCharacters: MAX_TOTAL_STRING_CHARACTERS,
  remainingValues: MAX_TOTAL_VALUES,
  truncations: 0,
});

export const sanitizeString = (
  value: string,
  budget: SanitizationBudget,
): string => {
  if (budget.remainingCharacters === 0) {
    budget.truncations += 1;
    return "[TRUNCATED]";
  }
  const maximum = Math.min(
    value.length,
    MAX_STRING_LENGTH,
    budget.remainingCharacters,
  );
  budget.remainingCharacters -= maximum;
  if (maximum === value.length) return value;
  budget.truncations += 1;
  return `${value.slice(0, Math.max(0, maximum - 1))}…`;
};

const sanitizeEntries = (
  entries: readonly (readonly [string, unknown])[],
  depth: number,
  budget: SanitizationBudget,
): Record<string, unknown> =>
  Object.fromEntries(
    entries.slice(0, MAX_OBJECT_ENTRIES).map(([key, value]) => {
      const safeKey = sanitizeString(key, budget);
      if (key === "[NON_STRING_KEY]") budget.truncations += 1;
      if (SENSITIVE_KEY.test(key)) budget.truncations += 1;
      return [
        safeKey,
        key.length > MAX_STRING_LENGTH || SENSITIVE_KEY.test(key)
          ? "[REDACTED]"
          : sanitize(value, depth + 1, budget),
      ];
    }),
  );

const takeIterator = <TValue>(
  iterator: Iterator<TValue>,
  remaining: number,
  values: readonly TValue[] = [],
): readonly TValue[] => {
  if (remaining === 0) return values;
  const next = iterator.next();
  return next.done
    ? values
    : takeIterator(iterator, remaining - 1, [...values, next.value]);
};

const boundedMapEntries = (
  value: Map<unknown, unknown>,
): readonly (readonly [string, unknown])[] =>
  takeIterator(Map.prototype.entries.call(value), MAX_OBJECT_ENTRIES + 1).map(
    ([key, entryValue]) => [
      typeof key === "string" ? key : "[NON_STRING_KEY]",
      entryValue,
    ],
  );

const isScalar = (
  value: unknown,
): value is bigint | boolean | null | number | string | undefined =>
  value === undefined ||
  value === null ||
  typeof value === "bigint" ||
  typeof value === "boolean" ||
  typeof value === "number" ||
  typeof value === "string";

const sanitizeScalar = (
  value: bigint | boolean | null | number | string | undefined,
  budget: SanitizationBudget,
): boolean | null | number | string | undefined => {
  if (typeof value === "string") return sanitizeString(value, budget);
  return typeof value === "bigint" ? value.toString() : value;
};

const sanitizeCollection = (
  value: Map<unknown, unknown> | readonly unknown[],
  depth: number,
  budget: SanitizationBudget,
): unknown => {
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) budget.truncations += 1;
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((entry) => sanitize(entry, depth + 1, budget));
  }
  const entries = boundedMapEntries(value as Map<unknown, unknown>);
  if (entries.length > MAX_OBJECT_ENTRIES) budget.truncations += 1;
  return sanitizeEntries(entries, depth, budget);
};

export const sanitize = (
  value: unknown,
  depth: number,
  budget: SanitizationBudget,
): unknown => {
  if (budget.remainingValues === 0) {
    budget.truncations += 1;
    return "[TRUNCATED]";
  }
  budget.remainingValues -= 1;
  if (depth >= MAX_VALUE_DEPTH) {
    budget.truncations += 1;
    return "[TRUNCATED]";
  }
  if (isScalar(value)) return sanitizeScalar(value, budget);
  if (Array.isArray(value) || value instanceof Map)
    return sanitizeCollection(value, depth, budget);
  if (typeof value === "object") {
    budget.truncations += 1;
    return "[UNSTRUCTURED_OBJECT]";
  }
  budget.truncations += 1;
  return typeof value === "function" ? "[FUNCTION]" : "[SYMBOL]";
};

const retainSanitizedValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(retainSanitizedValue);
  if (value !== null && typeof value === "object") {
    return new Map(
      Object.entries(value).map(([key, entry]) => [
        key,
        retainSanitizedValue(entry),
      ]),
    );
  }
  return value;
};

export const sanitizeSpanValue = (
  value: unknown,
  budget: SanitizationBudget,
): { readonly normalized: boolean; readonly value: unknown } => {
  const truncations = budget.truncations;
  try {
    const sanitized = sanitize(value, 0, budget);
    return {
      normalized: budget.truncations > truncations,
      value: retainSanitizedValue(sanitized),
    };
  } catch {
    budget.truncations += 1;
    return { normalized: true, value: "[TRUNCATED]" };
  }
};
