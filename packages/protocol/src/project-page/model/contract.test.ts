import { describe, expect, it } from "vitest";

import {
  accepts,
  at,
  live,
  markdown,
  metric,
  page,
} from "../testing/project-page-fixture.js";

import {
  projectPageBlockDefinitionSchema,
  projectPageSchema,
} from "./contract.js";
import {
  MAX_PROJECT_PAGE_BLOCKS,
  MAX_PROJECT_PAGE_MARKDOWN_BYTES,
} from "./effect-schema.js";

/** A Page holding one two-column table with these rows. */
const table = (rows: unknown): boolean =>
  accepts(projectPageSchema, {
    ...page,
    blocks: [
      {
        ...markdown,
        body: {
          columns: [
            { key: "name", label: "Name", type: "text" },
            { key: "count", label: "Count", type: "number" },
          ],
          rows,
        },
        type: "table",
      },
    ],
  });

/** Whether a Page holding one block of `type` with `body` parses. */
const block = (type: string, body: unknown): boolean =>
  accepts(projectPageSchema, {
    ...page,
    blocks: [{ ...markdown, body, type }],
  });
const chart = (series: unknown, extra: object = {}): boolean =>
  block("chart", { kind: "bar", series, summary: "CI time fell.", ...extra });
const sparkline = (points: unknown): boolean =>
  block("metric", { measuredAt: at, sparkline: points, value: 1 });
const ones = (length: number): readonly number[] =>
  Array.from({ length }, () => 1);

describe("project page documents", () => {
  it("accepts a Page with markdown, metric and live blocks", () => {
    expect(projectPageSchema.parse(page)).toEqual(page);
  });

  it("refuses an unknown field, an html block and a duplicate block id", () => {
    expect(accepts(projectPageSchema, { ...page, extra: 1 })).toBe(false);
    expect(
      accepts(projectPageSchema, {
        ...page,
        blocks: [{ ...markdown, body: { html: "<b>x</b>" }, type: "html" }],
      }),
    ).toBe(false);
    expect(
      accepts(projectPageSchema, { ...page, blocks: [markdown, markdown] }),
    ).toBe(false);
  });

  it("refuses a body that does not match its type", () => {
    expect(
      accepts(projectPageSchema, {
        ...page,
        blocks: [{ ...markdown, body: metric.body }],
      }),
    ).toBe(false);
  });

  it("bounds markdown by UTF-8 bytes and a Page by its block count", () => {
    const text = "é".repeat(MAX_PROJECT_PAGE_MARKDOWN_BYTES / 2 + 1);
    expect(
      accepts(projectPageSchema, {
        ...page,
        blocks: [{ ...markdown, body: { text } }],
      }),
    ).toBe(false);
    const blocks = Array.from(
      { length: MAX_PROJECT_PAGE_BLOCKS + 1 },
      (_, index) => ({ ...markdown, id: `blk_${String(index)}` }),
    );
    expect(accepts(projectPageSchema, { ...page, blocks })).toBe(false);
  });

  it("keeps a metric's value and its measuring time together", () => {
    const { measuredAt: _measuredAt, ...unmeasured } = metric.body;
    expect(
      accepts(projectPageSchema, {
        ...page,
        blocks: [{ ...metric, body: unmeasured }],
      }),
    ).toBe(false);
    expect(
      accepts(projectPageSchema, {
        ...page,
        blocks: [{ ...metric, body: { freshness: "PT1H" } }],
      }),
    ).toBe(true);
  });

  it("refuses a binding that names a Workspace or Session, a write or an unknown read", () => {
    const { revision: _revision, ...definition } = live;
    const binding = (body: unknown) =>
      accepts(projectPageBlockDefinitionSchema, { ...definition, body });
    expect(accepts(projectPageBlockDefinitionSchema, definition)).toBe(true);
    // A Project the schema admits; the Node refuses one other than the Page's.
    expect(binding({ ...live.body, params: { projectId: "project_02" } })).toBe(
      true,
    );
    expect(
      binding({ ...live.body, params: { workspaceId: "workspace_02" } }),
    ).toBe(false);
    expect(binding({ ...live.body, params: { sessionId: "session_02" } })).toBe(
      false,
    );
    expect(
      binding({ operation: "board.task.list", view: "board" }) &&
        binding({ operation: "goal.list", view: "goal" }),
    ).toBe(true);
    expect(binding({ ...live.body, operation: "session.stop" })).toBe(false);
    expect(binding({ ...live.body, view: "html" })).toBe(false);
  });

  it("refuses a link that is not http or https and a grant of another kind", () => {
    const links = (url: string) =>
      accepts(projectPageSchema, {
        ...page,
        blocks: [
          {
            ...markdown,
            body: { items: [{ label: "Run", url }] },
            type: "links",
          },
        ],
      });
    expect(links("https://example.com/runs/812")).toBe(true);
    expect(links("javascript:alert(1)")).toBe(false);
    expect(
      accepts(projectPageSchema, {
        ...page,
        blocks: [{ ...markdown, keeper: "everyone" }],
      }),
    ).toBe(false);
  });

  it("checks one cell per column in a table", () => {
    expect(
      table([
        ["ci", 3],
        ["docs", ""],
      ]),
    ).toBe(true);
    expect(table([["ci"]])).toBe(false);
  });

  it("bounds callout, kv, chart and sparkline bodies to finite, short data", () => {
    expect(
      block("callout", {
        text: "Freeze on Friday.",
        title: "Freeze",
        tone: "warn",
      }),
    ).toBe(true);
    expect(block("callout", { text: "Freeze.", tone: "red" })).toBe(false);
    expect(block("kv", { items: [{ key: "Channel", value: "canary" }] })).toBe(
      true,
    );
    expect(block("kv", { items: [] })).toBe(false);
    expect(
      chart([{ label: "p95", points: ones(60) }], {
        labels: ["Mon"],
        unit: "min",
      }),
    ).toBe(true);
    expect(chart([{ label: "p95", points: ones(61) }])).toBe(false);
    expect(
      chart(Array.from({ length: 5 }, () => ({ label: "p95", points: [1] }))),
    ).toBe(false);
    expect(chart([{ label: "p95", points: [] }])).toBe(false);
    expect(chart([{ label: "p95", points: [Number.NaN] }])).toBe(false);
    expect(chart([{ label: "p95", points: [Number.POSITIVE_INFINITY] }])).toBe(
      false,
    );
    expect(
      block("chart", {
        kind: "pie",
        series: [{ label: "p95", points: [1] }],
        summary: "x",
      }),
    ).toBe(false);
    expect(
      block("chart", { kind: "line", series: [{ label: "p95", points: [1] }] }),
    ).toBe(false);
    expect(sparkline(ones(32))).toBe(true);
    expect(sparkline(ones(33))).toBe(false);
    expect(sparkline([Number.NEGATIVE_INFINITY])).toBe(false);
  });
});
