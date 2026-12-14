import { describe, expect, it } from "vitest";

import {
  metaToolAskInputSchema,
  metaToolAskResultSchema,
  metaToolCallResultSchema,
  metaToolDescribeInputSchema,
  metaToolDescribeResultSchema,
  metaToolInvocationSchema,
  metaToolPreviewResultSchema,
  metaToolSearchInputSchema,
  metaToolSearchResultSchema,
  metaToolWaitInputSchema,
  metaToolWaitResultSchema,
} from "./contract.js";

type Parser = { readonly safeParse: (input: unknown) => { success: boolean } };

const accepts = (schema: Parser, inputs: readonly unknown[]) =>
  inputs.map((input) => schema.safeParse(input).success);

const operation = "session.create";
const commandId = "cmd_01";
const invocation = { commandId, input: { title: "Fix" }, operation } as const;
const entry = { domain: "session", operation, risk: "R2" } as const;
const target = { id: "run_01", kind: "run" } as const;

const settled = (state: string, kind = "run") => ({
  outcome: "settled",
  state,
  target: { id: "x_01", kind },
  tool: "wait",
});

const search = (matches: readonly unknown[]) => ({
  matches,
  tool: "search",
  truncated: false,
});

const withDomain = (value: string) => search([{ ...entry, domain: value }]);
const described = (description: string) => ({
  ...entry,
  description,
  inputSchema: {},
  outcome: "described",
  tool: "describe",
});
const previewed = (summary: string) => ({
  commandId,
  next: "ask",
  operation,
  outcome: "previewed",
  risk: "R2",
  summary,
  tool: "preview",
});

describe("meta-tool inputs", () => {
  it("accepts each tool's input", () => {
    expect([
      metaToolSearchInputSchema.safeParse({ query: "create session" }).success,
      metaToolDescribeInputSchema.safeParse({ operation }).success,
      metaToolInvocationSchema.safeParse(invocation).success,
      metaToolInvocationSchema.safeParse({ ...invocation, input: {} }).success,
      metaToolWaitInputSchema.safeParse({ target, timeoutMs: 1 }).success,
      metaToolAskInputSchema.safeParse({ ...invocation, reason: "Needs a run" })
        .success,
    ]).toEqual([true, true, true, true, true, true]);
  });

  it("rejects a bad ID, a missing command ID and excess input", () => {
    expect(
      accepts(metaToolDescribeInputSchema, [
        { operation: "session" },
        { operation: "Session.Create" },
        {},
      ]),
    ).toEqual([false, false, false]);
    expect(
      accepts(metaToolInvocationSchema, [
        { input: {}, operation },
        { ...invocation, commandId: "" },
        { ...invocation, input: "text" },
        { ...invocation, extra: 1 },
      ]),
    ).toEqual([false, false, false, false]);
    expect(accepts(metaToolAskInputSchema, [invocation])).toEqual([false]);
  });

  it("bounds a search query at 200 characters on one line", () => {
    expect(
      accepts(metaToolSearchInputSchema, [
        { query: "x".repeat(200) },
        { query: "x".repeat(201) },
        { query: "" },
        { query: "two\nlines" },
        { extra: true, query: "x" },
      ]),
    ).toEqual([true, false, false, false, false]);
  });

  it("bounds a search limit at 1 to 20", () => {
    expect(
      accepts(metaToolSearchInputSchema, [
        { limit: 20, query: "x" },
        { limit: 21, query: "x" },
        { limit: 0, query: "x" },
      ]),
    ).toEqual([true, false, false]);
  });

  it("accepts a 60,000 ms wait", () => {
    expect(
      metaToolWaitInputSchema.safeParse({ target, timeoutMs: 60_000 }).success,
    ).toBe(true);
  });

  it("refuses a 60,001 ms wait", () => {
    expect(
      metaToolWaitInputSchema.safeParse({ target, timeoutMs: 60_001 }).success,
    ).toBe(false);
  });

  it("waits on a run or task alone, for a whole number of milliseconds", () => {
    expect(
      accepts(metaToolWaitInputSchema, [
        { target },
        { target, timeoutMs: 0 },
        { target, timeoutMs: 1.5 },
        { target: { id: "s_01", kind: "session" }, timeoutMs: 1 },
      ]),
    ).toEqual([false, false, false, false]);
  });

  it("bounds an ask reason at 1,024 characters", () => {
    expect(
      accepts(metaToolAskInputSchema, [
        { ...invocation, reason: "x".repeat(1024) },
        { ...invocation, reason: "x".repeat(1025) },
        { ...invocation, reason: "" },
      ]),
    ).toEqual([true, false, false]);
  });
});

describe("meta-tool results", () => {
  it("never answers an R2 or R3 call as a success", () => {
    const call = { commandId, operation, tool: "call" } as const;
    expect(
      accepts(metaToolCallResultSchema, [
        { ...call, outcome: "completed", result: 1, risk: "R0" },
        { ...call, outcome: "accepted", risk: "R1", waitFor: target },
        { ...call, outcome: "ask-required", risk: "R2" },
        { ...call, outcome: "ask-required", risk: "R3" },
        { operation, outcome: "not-found", tool: "call" },
        { operation, outcome: "command-id-conflict", tool: "call" },
      ]),
    ).toEqual([true, true, true, true, true, true]);
    expect(
      accepts(metaToolCallResultSchema, [
        { ...call, outcome: "completed", result: 1, risk: "R2" },
        { ...call, outcome: "completed", result: 1, risk: "R3" },
        { ...call, outcome: "accepted", risk: "R2", waitFor: target },
        { ...call, outcome: "ask-required", risk: "R1" },
        { ...call, outcome: "ask-required", risk: "R2", tool: "preview" },
      ]),
    ).toEqual([false, false, false, false, false]);
  });

  it("previews with the tool that runs the risk", () => {
    const summary = previewed("Creates one Session.");
    expect(
      accepts(metaToolPreviewResultSchema, [
        { ...summary, next: "call", risk: "R1" },
        { ...summary, next: "ask", risk: "R2" },
        { operation, outcome: "command-id-conflict", tool: "preview" },
        { ...summary, next: "call", risk: "R2" },
        { ...summary, next: "ask", risk: "R0" },
      ]),
    ).toEqual([true, true, true, false, false]);
  });

  it("settles a run or task in a terminal state alone", () => {
    expect(
      accepts(metaToolWaitResultSchema, [
        settled("succeeded"),
        settled("failed", "task"),
        settled("cancelled", "task"),
        { outcome: "timed-out", target, tool: "wait" },
      ]),
    ).toEqual([true, true, true, true]);
    expect(
      accepts(metaToolWaitResultSchema, [
        settled("active"),
        settled("open"),
        settled("ready", "task"),
        settled("made-up"),
        { outcome: "settled", target, tool: "wait" },
        { outcome: "timed-out", state: "failed", target, tool: "wait" },
      ]),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("bounds search matches at 20 and a summary at 160 characters", () => {
    expect(
      accepts(metaToolSearchResultSchema, [
        search(Array.from({ length: 20 }, () => entry)),
        search([{ ...entry, summary: "x".repeat(160) }]),
        search(Array.from({ length: 21 }, () => entry)),
        search([{ ...entry, summary: "x".repeat(161) }]),
        search([{ ...entry, risk: "R4" }]),
        search([{ ...entry, extra: 1 }]),
      ]),
    ).toEqual([true, true, false, false, false, false]);
  });

  it("keeps describe and ask strict", () => {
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
        { operation, outcome: "command-id-conflict", tool: "describe" },
      ]),
    ).toEqual([true, true, false, false, false]);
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

  it("bounds a domain at 64 characters of a feature ID", () => {
    expect(
      accepts(metaToolSearchResultSchema, [
        withDomain("a".repeat(64)),
        withDomain("harness-install"),
        withDomain("a".repeat(65)),
        withDomain("Session"),
        withDomain("session-"),
      ]),
    ).toEqual([true, true, false, false, false]);
  });

  it("bounds a description at 1,024 characters on one line", () => {
    expect(
      accepts(metaToolDescribeResultSchema, [
        described("x".repeat(1024)),
        described("x".repeat(1025)),
        described(""),
        described("two\nlines"),
      ]),
    ).toEqual([true, false, false, false]);
  });

  it("bounds a preview summary at 1,024 characters on one line", () => {
    expect(
      accepts(metaToolPreviewResultSchema, [
        previewed("x".repeat(1024)),
        previewed("x".repeat(1025)),
        previewed(""),
        previewed("two\nlines"),
      ]),
    ).toEqual([true, false, false, false]);
  });

  it("refuses an ask whose input names a second command ID", () => {
    expect(
      accepts(metaToolAskResultSchema, [
        { operation, outcome: "command-id-conflict", tool: "ask" },
        { commandId, operation, outcome: "command-id-conflict", tool: "ask" },
      ]),
    ).toEqual([true, false]);
  });

  it("says whether more matches than the limit exist", () => {
    expect(
      accepts(metaToolSearchResultSchema, [
        { matches: [], tool: "search", truncated: false },
        { matches: [entry], tool: "search", truncated: true },
        { matches: [entry], tool: "search" },
        { matches: [entry], tool: "search", truncated: "yes" },
      ]),
    ).toEqual([true, true, false, false]);
  });
});
