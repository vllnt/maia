import { Schema } from "effect";

import { decodeWith } from "./schema.js";

const tokenBreakdownSchema = Schema.Struct({
  cachedInputTokens: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  reasoningOutputTokens: Schema.Number,
  totalTokens: Schema.Number,
});

export type TokenBreakdown = typeof tokenBreakdownSchema.Type;

export const decodeTokenUsage = decodeWith(
  Schema.Struct({
    tokenUsage: Schema.Struct({
      last: tokenBreakdownSchema,
      modelContextWindow: Schema.optional(Schema.NullOr(Schema.Number)),
      total: tokenBreakdownSchema,
    }),
  }),
);

export const subtract = (
  total: TokenBreakdown,
  last: TokenBreakdown,
): TokenBreakdown => ({
  cachedInputTokens: total.cachedInputTokens - last.cachedInputTokens,
  inputTokens: total.inputTokens - last.inputTokens,
  outputTokens: total.outputTokens - last.outputTokens,
  reasoningOutputTokens:
    total.reasoningOutputTokens - last.reasoningOutputTokens,
  totalTokens: total.totalTokens - last.totalTokens,
});

export type Context = { contextTokens?: number; contextWindow?: number };

/** The last call's input against the model's window; empty without a window. */
export const contextOf = (
  last: TokenBreakdown,
  window: null | number | undefined,
): Context =>
  window === null || window === undefined || window <= 0
    ? {}
    : {
        contextTokens: Math.max(0, Math.round(last.inputTokens)),
        contextWindow: Math.round(window),
      };

export const difference = (
  baseline: TokenBreakdown,
  latest: TokenBreakdown,
  key: keyof TokenBreakdown,
): number => Math.max(0, Math.round(latest[key] - baseline[key]));
