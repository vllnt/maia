import { describe, expect, it } from "vitest";

import {
  metaToolAskInputSchema,
  metaToolAskResultSchema,
  metaToolCallInputSchema,
  metaToolCallResultSchema,
  metaToolDescribeInputSchema,
  metaToolDescribeResultSchema,
  metaToolGrantSchema,
  metaToolPreviewInputSchema,
  metaToolPreviewResultSchema,
  metaToolSearchInputSchema,
  metaToolSearchResultSchema,
  metaToolWaitInputSchema,
  metaToolWaitResultSchema,
} from "./contract.js";
import {
  MAX_META_TOOL_SEARCH_RESULTS,
  MAX_META_TOOL_WAIT_TIMEOUT_MS,
} from "./policy.js";

type Parser = { readonly safeParse: (input: unknown) => { success: boolean } };

const accepts = (schema: Parser, inputs: readonly unknown[]) =>
  inputs.map((input) => schema.safeParse(input).success);

const operation = "session.create";
const commandId = "cmd_01";
const invocation = { commandId, input: { title: "Fix" }, operation } as const;
const entry = { domain: "session", operation, risk: "R2" } as const;
const target = { id: "run_01", kind: "run" } as const;

describe("meta-tool inputs", () => {
  it("accepts each tool's input", () => {
    expect([
      metaToolSearchInputSchema.safeParse({ query: "create session" }).success,
      metaToolSearchInputSchema.safeParse({
        limit: MAX_META_TOOL_SEARCH_RESULTS,
        query: "x",
      }).success,
      metaToolDescribeInputSchema.safeParse({ operation }).success,
      metaToolPreviewInputSchema.safeParse(invocation).success,
      metaToolCallInputSchema.safeParse({ ...invocation, input: {} }).success,
      metaToolWaitInputSchema.safeParse({
        target,
        timeoutMs: MAX_META_TOOL_WAIT_TIMEOUT_MS,
      }).success,
      metaToolAskInputSchema.safeParse({ ...invocation, reason: "Needs a run" })
        .success,
    ]).toEqual([true, true, true, true, true, true, true]);
  });

  it("rejects an unbounded search, a bad ID, a missing command ID and excess input", () => {
    expect(
      accepts(metaToolSearchInputSchema, [
        { query: "" },
        { query: "two\nlines" },
        { query: "x".repeat(201) },
        { limit: 0, query: "x" },
        { limit: MAX_META_TOOL_SEARCH_RESULTS + 1, query: "x" },
        { extra: true, query: "x" },
      ]),
    ).toEqual([false, false, false, false, false, false]);
    expect(
      accepts(metaToolDescribeInputSchema, [
        { operation: "session" },
        { operation: "Session.Create" },
        {},
      ]),
    ).toEqual([false, false, false]);
    expect(
      accepts(metaToolCallInputSchema, [
        { input: {}, operation },
        { ...invocation, commandId: "" },
        { ...invocation, input: "text" },
        { ...invocation, extra: 1 },
      ]),
    ).toEqual([false, false, false, false]);
    expect(
      accepts(metaToolPreviewInputSchema, [{ input: {}, operation }]),
    ).toEqual([false]);
    expect(accepts(metaToolAskInputSchema, [invocation])).toEqual([false]);
  });

  it("bounds wait by a timeout on a run or task", () => {
    expect(
      accepts(metaToolWaitInputSchema, [
        { target },
        { target, timeoutMs: 0 },
        { target, timeoutMs: MAX_META_TOOL_WAIT_TIMEOUT_MS + 1 },
        { target, timeoutMs: 1.5 },
        { target: { id: "s_01", kind: "session" }, timeoutMs: 1 },
      ]),
    ).toEqual([false, false, false, false, false]);
  });

  it("holds a grant of distinct operation IDs and domains", () => {
    expect(
      accepts(metaToolGrantSchema, [
        { domains: ["session"], operations: [operation] },
        { domains: [], operations: [] },
        { domains: ["session", "session"], operations: [] },
        { domains: [], operations: [operation, operation] },
        { domains: ["Session"], operations: [] },
        { operations: [] },
      ]),
    ).toEqual([true, true, false, false, false, false]);
  });
});

describe("meta-tool results", () => {
  it("never answers an R2 or R3 call as a success", () => {
    expect(
      accepts(metaToolCallResultSchema, [
        {
          commandId,
          operation,
          outcome: "completed",
          result: 1,
          risk: "R0",
          tool: "call",
        },
        {
          commandId,
          operation,
          outcome: "accepted",
          risk: "R1",
          tool: "call",
          waitFor: target,
        },
        {
          commandId,
          operation,
          outcome: "ask-required",
          risk: "R2",
          tool: "call",
        },
        {
          commandId,
          operation,
          outcome: "ask-required",
          risk: "R3",
          tool: "call",
        },
        { operation, outcome: "not-found", tool: "call" },
      ]),
    ).toEqual([true, true, true, true, true]);
    expect(
      accepts(metaToolCallResultSchema, [
        {
          commandId,
          operation,
          outcome: "completed",
          result: 1,
          risk: "R2",
          tool: "call",
        },
        {
          commandId,
          operation,
          outcome: "completed",
          result: 1,
          risk: "R3",
          tool: "call",
        },
        {
          commandId,
          operation,
          outcome: "accepted",
          risk: "R2",
          tool: "call",
          waitFor: target,
        },
        {
          commandId,
          operation,
          outcome: "ask-required",
          risk: "R1",
          tool: "call",
        },
        {
          commandId,
          operation,
          outcome: "ask-required",
          risk: "R2",
          tool: "preview",
        },
      ]),
    ).toEqual([false, false, false, false, false]);
  });

  it("previews with the tool that runs the risk", () => {
    const previewed = {
      commandId,
      operation,
      outcome: "previewed",
      summary: "Creates one Session.",
      tool: "preview",
    } as const;
    expect(
      accepts(metaToolPreviewResultSchema, [
        { ...previewed, next: "call", risk: "R1" },
        { ...previewed, next: "ask", risk: "R2" },
        { ...previewed, next: "call", risk: "R2" },
        { ...previewed, next: "ask", risk: "R0" },
      ]),
    ).toEqual([true, true, false, false]);
  });

  it("bounds search matches and keeps describe, wait and ask strict", () => {
    expect(
      accepts(metaToolSearchResultSchema, [
        { matches: [entry], tool: "search", truncated: false },
        {
          matches: Array.from(
            { length: MAX_META_TOOL_SEARCH_RESULTS + 1 },
            () => entry,
          ),
          tool: "search",
          truncated: true,
        },
        {
          matches: [{ ...entry, risk: "R4" }],
          tool: "search",
          truncated: false,
        },
        { matches: [{ ...entry, extra: 1 }], tool: "search", truncated: false },
      ]),
    ).toEqual([true, false, false, false]);
    expect(
      accepts(metaToolDescribeResultSchema, [
        {
          ...entry,
          inputSchema: { type: "object" },
          outcome: "described",
          tool: "describe",
        },
        { operation, outcome: "not-found", tool: "describe" },
        { ...entry, outcome: "described", tool: "describe" },
        { operation, outcome: "not-found", risk: "R0", tool: "describe" },
      ]),
    ).toEqual([true, true, false, false]);
    expect(
      accepts(metaToolWaitResultSchema, [
        { outcome: "settled", state: "succeeded", target, tool: "wait" },
        { outcome: "timed-out", target, tool: "wait" },
        { outcome: "settled", target, tool: "wait" },
        { outcome: "timed-out", state: "failed", target, tool: "wait" },
      ]),
    ).toEqual([true, true, false, false]);
    expect(
      accepts(metaToolAskResultSchema, [
        {
          askId: "ask_01",
          commandId,
          operation,
          outcome: "opened",
          tool: "ask",
        },
        { operation, outcome: "not-found", tool: "ask" },
        { commandId, operation, outcome: "opened", tool: "ask" },
      ]),
    ).toEqual([true, true, false]);
  });
});
