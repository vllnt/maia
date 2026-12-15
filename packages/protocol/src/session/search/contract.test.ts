import { describe, expect, it } from "vitest";

import {
  coordinatorToolDefinitions,
  workerToolDefinitions,
} from "../../coordinator-tool/index.js";
import {
  agentExposureOf,
  MAIA_FEATURE_OPERATIONS,
} from "../../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../../session-guard/index.js";

import {
  sessionSearchParametersSchema as parameters,
  sessionSearchResultSchema as result,
} from "./contract.js";
import {
  DEFAULT_SESSION_SEARCH_PAGE_SIZE,
  MAX_SESSION_SEARCH_PAGE_SIZE,
  MAX_SESSION_SEARCH_QUERY_BYTES,
  MAX_SESSION_SEARCH_SNIPPET_LENGTH,
} from "./policy.js";

const at = "2026-12-04T10:00:00.000Z";
const titleHit = {
  at,
  field: "title",
  projectId: "project_01",
  sessionId: "session_01",
  snippet: { ranges: [{ end: 6, start: 0 }], text: "Deploy the node" },
  title: "Deploy the node",
} as const;
const messageHit = {
  at,
  field: "message",
  projectId: "project_01",
  role: "assistant",
  sessionId: "session_02",
  snippet: {
    ranges: [
      { end: 14, start: 8 },
      { end: 30, start: 24 },
    ],
    text: "…ran the deploy and the deploy passed",
  },
  turnId: "turn_01",
} as const;
const page = { items: [titleHit, messageHit], method: "session.search" };

const accepts = (schema: typeof parameters | typeof result, value: unknown) =>
  schema.safeParse(value).success;
/** `count` two-character ranges, three characters apart. */
const ranges = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    end: index * 3 + 2,
    start: index * 3,
  }));
const withSnippet = (snippet: unknown) => ({
  ...page,
  items: [{ ...titleHit, snippet }],
});

describe("session.search parameters", () => {
  it("takes a trimmed query of 1 to 256 bytes and nothing else but a scope, a limit and a cursor", () => {
    expect(parameters.parse({ query: "deploy" })).toEqual({ query: "deploy" });
    expect(
      parameters.parse({
        afterCursor: "abc_DEF-123",
        limit: 5,
        projectId: "project_01",
        query: "deploy node",
      }),
    ).toEqual({
      afterCursor: "abc_DEF-123",
      limit: 5,
      projectId: "project_01",
      query: "deploy node",
    });
    [
      {},
      { query: "" },
      { query: " deploy" },
      { query: "deploy " },
      { query: "   " },
      { query: "two\nlines" },
      { query: "nul\0" },
      { extra: 1, query: "deploy" },
      { query: 7 },
    ].forEach((invalid) => {
      expect(accepts(parameters, invalid)).toBe(false);
    });
  });

  it("counts the query in UTF-8 bytes, not characters", () => {
    expect(MAX_SESSION_SEARCH_QUERY_BYTES).toBe(256);
    expect(accepts(parameters, { query: "x".repeat(256) })).toBe(true);
    expect(accepts(parameters, { query: "x".repeat(257) })).toBe(false);
    expect(accepts(parameters, { query: "é".repeat(128) })).toBe(true);
    expect(accepts(parameters, { query: "é".repeat(129) })).toBe(false);
    expect(accepts(parameters, { query: "日".repeat(85) })).toBe(true);
    expect(accepts(parameters, { query: "日".repeat(86) })).toBe(false);
  });

  it("limits a page to 1 to 50 hits and bounds the scope and the cursor", () => {
    expect(MAX_SESSION_SEARCH_PAGE_SIZE).toBe(50);
    expect(DEFAULT_SESSION_SEARCH_PAGE_SIZE).toBe(20);
    [1, 50].forEach((limit) => {
      expect(accepts(parameters, { limit, query: "a" })).toBe(true);
    });
    [0, 51, -1, 1.5, "5"].forEach((limit) => {
      expect(accepts(parameters, { limit, query: "a" })).toBe(false);
    });
    [
      { projectId: "" },
      { projectId: "has space" },
      { afterCursor: "" },
      { afterCursor: "not a cursor!" },
      { afterCursor: "a".repeat(513) },
    ].forEach((invalid) => {
      expect(accepts(parameters, { ...invalid, query: "a" })).toBe(false);
    });
    expect(
      accepts(parameters, { afterCursor: "a".repeat(512), query: "a" }),
    ).toBe(true);
  });
});

describe("session.search result", () => {
  it("answers a page of title and message hits, each with a bounded snippet and its match offsets", () => {
    expect(result.parse(page)).toEqual(page);
    expect(result.parse({ ...page, nextCursor: "eyJ0IjowfQ" }).nextCursor).toBe(
      "eyJ0IjowfQ",
    );
    expect(accepts(result, { items: [], method: "session.search" })).toBe(true);
  });

  it("carries a Session's title only when it has one", () => {
    const { title: _title, ...untitled } = titleHit;
    expect(accepts(result, { ...page, items: [untitled] })).toBe(true);
    expect(
      accepts(result, { ...page, items: [{ ...titleHit, title: "" }] }),
    ).toBe(false);
    expect(
      accepts(result, {
        ...page,
        items: [{ ...titleHit, title: "x".repeat(81) }],
      }),
    ).toBe(false);
  });

  it("names the turn and the side that spoke on a message hit, and neither on a title hit", () => {
    const { turnId: _turnId, ...noTurn } = messageHit;
    const { role: _role, ...noRole } = messageHit;
    [
      noTurn,
      noRole,
      { ...messageHit, role: "tool" },
      { ...messageHit, turnId: "" },
      { ...titleHit, turnId: "turn_01" },
      { ...titleHit, role: "user" },
      { ...messageHit, field: "body" },
    ].forEach((invalid) => {
      expect(accepts(result, { ...page, items: [invalid] })).toBe(false);
    });
    expect(
      accepts(result, { ...page, items: [{ ...messageHit, role: "user" }] }),
    ).toBe(true);
  });

  it("holds a page to 50 hits and never carries HTML or a field it does not name", () => {
    const hits = (count: number) =>
      Array.from({ length: count }, () => titleHit);
    expect(accepts(result, { ...page, items: hits(50) })).toBe(true);
    expect(accepts(result, { ...page, items: hits(51) })).toBe(false);
    expect(accepts(result, { ...page, extra: 1 })).toBe(false);
    expect(
      accepts(result, { ...page, items: [{ ...titleHit, html: "<b>x</b>" }] }),
    ).toBe(false);
    expect(accepts(result, { ...page, method: "session.list" })).toBe(false);
  });

  it("bounds a snippet to 240 characters and keeps its ranges ordered, apart and inside it", () => {
    expect(MAX_SESSION_SEARCH_SNIPPET_LENGTH).toBe(240);
    const text = "x".repeat(MAX_SESSION_SEARCH_SNIPPET_LENGTH);
    expect(accepts(result, withSnippet({ ranges: [], text }))).toBe(true);
    expect(accepts(result, withSnippet({ ranges: [], text: `${text}x` }))).toBe(
      false,
    );
    expect(accepts(result, withSnippet({ ranges: [], text: "" }))).toBe(false);
    const text16 = "abcdefghijklmnopqrstuvwxyz".repeat(2);
    expect(
      accepts(result, withSnippet({ ranges: ranges(16), text: text16 })),
    ).toBe(true);
    expect(
      accepts(result, withSnippet({ ranges: ranges(17), text: text16 })),
    ).toBe(false);
    [
      [{ end: 5, start: 5 }],
      [{ end: 3, start: 5 }],
      [{ end: 4, start: -1 }],
      [{ end: 200, start: 0 }],
      [
        { end: 6, start: 4 },
        { end: 9, start: 5 },
      ],
      [
        { end: 9, start: 7 },
        { end: 3, start: 1 },
      ],
      [{ end: 2.5, start: 1 }],
    ].forEach((bad) => {
      expect(
        accepts(result, withSnippet({ ranges: bad, text: "abcdefghij" })),
      ).toBe(false);
    });
  });
});

describe("session.search registry entry", () => {
  const entry = MAIA_FEATURE_OPERATIONS.find(
    ({ method }) => method === "session.search",
  );

  it("is a plain read: no receipt, no confirmation, no revision guard", () => {
    expect(entry?.nodeHandler).toBe("session");
    expect(entry?.policy).toEqual({
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    });
    expect(entry?.primitives).toEqual(["read"]);
    expect(entry?.sdk).toEqual({
      client: "local-node",
      operation: "searchSessions",
    });
  });

  it("reaches the CLI, a paired client, the reviewed Desktop renderer and the coordinator as a read", () => {
    expect(entry?.projections).toMatchObject({
      cli: true,
      coordinator: { destructive: false, readOnly: true },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    });
    expect(agentExposureOf("session.search").access).toBe("unsupported");
    const tool = coordinatorToolDefinitions().find(
      ({ operation }) => operation === "session.search",
    );
    expect(tool).toMatchObject({
      destructive: false,
      name: "session_search",
      readOnly: true,
    });
  });

  it("is a read-only worker tool in the project group for every Session role, scoped to its own Project (SEARCH-ALL-NODES)", () => {
    expect(entry?.projections).toMatchObject({
      session: { group: "project" },
    });
    Object.entries(SESSION_ROLE_OPERATIONS).forEach(([role, operations]) => {
      expect(operations, role).toContain("session.search");
      const tool = workerToolDefinitions(
        role as keyof typeof SESSION_ROLE_OPERATIONS,
      ).find(({ name }) => name === "session_search");
      expect(tool, role).toMatchObject({
        destructive: false,
        operation: "session.search",
        readOnly: true,
      });
      expect(tool?.description).toMatch(
        /your Project's Session titles and messages/u,
      );
      expect(
        Object.keys(tool?.inputSchema.properties ?? {}).toSorted(),
      ).toEqual(["afterCursor", "limit", "projectId", "query"]);
    });
  });

  it("joins the Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.search",
        parameters: { query: "deploy" },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.search",
        parameters: { query: " deploy" },
      }).success,
    ).toBe(false);
    expect(localNodeSuccessResultSchema.safeParse(page).success).toBe(true);
  });
});
