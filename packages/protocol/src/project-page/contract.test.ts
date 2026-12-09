import { Predicate } from "effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  inputSchemaFor,
  makeEffectRuntimeSchema,
} from "../runtime-schema/effect-schema.js";

import {
  MAX_PROJECT_PAGE_BLOCKS,
  MAX_PROJECT_PAGE_MARKDOWN_BYTES,
  PAGE_BINDABLE_READS,
  PROJECT_PAGE_ERROR_CODES,
  projectPageArchiveResultSchema,
  projectPageBlockDefinitionSchema,
  projectPageChangedSchema,
  projectPageCreateParametersSchema,
  projectPageJsonSchema,
  projectPageMoveParametersSchema,
  projectPageMoveResultSchema,
  projectPagePatchParametersSchema,
  projectPagePatchResultSchema,
  projectPageSchema,
  projectPageShowParametersSchema,
  projectPageShowResultSchema,
} from "./contract.js";
import * as pageEffectSchemas from "./effect-schema.js";
import { PROJECT_PAGE_FEATURE_OPERATIONS } from "./feature.js";

const at = "2026-12-03T10:00:00.000Z";
const actor = {
  agent: "release-manager",
  parentChain: ["session_parent"],
  principal: { id: "local-user", kind: "person" },
  sessionId: "session_01",
} as const;
const markdown = {
  body: { text: "Ships Pages v1." },
  id: "blk_intro",
  keeper: "person:local-user",
  purpose: "What this release contains.",
  revision: "2",
  type: "markdown",
} as const;
const metric = {
  body: {
    freshness: "PT6H",
    measuredAt: at,
    source: "pr.status label release-blocker",
    unit: "issues",
    value: 3,
  },
  id: "blk_issues",
  keeper: "agent:release-manager",
  purpose: "Open release-blocking issues; the release ships at 0.",
  revision: "6",
  type: "metric",
} as const;
const live = {
  body: { operation: "inbox.list", params: { state: "open" }, view: "inbox" },
  id: "blk_waiting",
  keeper: "node",
  purpose: "Sessions of this Project waiting for a person.",
  revision: "1",
  type: "live",
} as const;
const page = {
  blocks: [markdown, metric, live],
  createdAt: at,
  id: "page_01",
  order: 1,
  projectId: "project_01",
  purpose: "Track readiness of the next release.",
  revision: "14",
  schemaVersion: "maia.page/v1",
  slug: "release",
  state: "active",
  structureRevision: "3",
  title: "Release",
  updatedAt: at,
  updatedBy: actor,
} as const;
const receipt = {
  actorId: "actor_01",
  aggregateRevision: "14",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "40",
  method: "project.page.patch",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "page_01", type: "project_page" },
  updatedAt: at,
} as const;

const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;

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

describe("project page requests", () => {
  it("shows a Page by id or by slug, never both", () => {
    expect(
      accepts(projectPageShowParametersSchema, {
        projectId: "project_01",
        slug: "home",
      }),
    ).toBe(true);
    expect(
      accepts(projectPageShowParametersSchema, {
        pageId: "page_01",
        projectId: "project_01",
        slug: "home",
      }),
    ).toBe(false);
    expect(
      accepts(projectPageShowParametersSchema, { projectId: "project_01" }),
    ).toBe(false);
    expect(
      accepts(projectPageShowParametersSchema, {
        projectId: "project_01",
        revision: "2",
        slug: "home",
      }),
    ).toBe(false);
  });

  it("names each block once in a patch and needs the structure revision for a structure change", () => {
    const set = {
      blockId: "blk_issues",
      body: metric.body,
      expectedRevision: "6",
      op: "block.set",
      type: "metric",
    };
    const base = {
      commandId: "command_01",
      pageId: "page_01",
      projectId: "project_01",
    };
    expect(
      accepts(projectPagePatchParametersSchema, { ...base, ops: [set] }),
    ).toBe(true);
    expect(
      accepts(projectPagePatchParametersSchema, { ...base, ops: [set, set] }),
    ).toBe(false);
    const move = {
      after: "blk_intro",
      blockId: "blk_issues",
      op: "block.move",
    };
    expect(
      accepts(projectPagePatchParametersSchema, { ...base, ops: [move] }),
    ).toBe(false);
    expect(
      accepts(projectPagePatchParametersSchema, {
        ...base,
        expectedStructureRevision: "3",
        ops: [move],
      }),
    ).toBe(true);
    expect(
      accepts(projectPagePatchParametersSchema, {
        ...base,
        expectedStructureRevision: "3",
        ops: [{ blockId: "blk_issues", op: "block.move" }],
      }),
    ).toBe(false);
    expect(
      accepts(projectPagePatchParametersSchema, { ...base, ops: [] }),
    ).toBe(false);
  });

  it("creates a Page with unique block ids and at most eight editor grants", () => {
    const { revision: _revision, ...definition } = markdown;
    const create = {
      blocks: [definition],
      commandId: "command_01",
      projectId: "project_01",
      purpose: "Track the release.",
      slug: "release",
      title: "Release",
    };
    expect(accepts(projectPageCreateParametersSchema, create)).toBe(true);
    expect(
      accepts(projectPageCreateParametersSchema, {
        ...create,
        blocks: [definition, definition],
      }),
    ).toBe(false);
    expect(
      accepts(projectPageCreateParametersSchema, {
        ...create,
        slug: "Release",
      }),
    ).toBe(false);
    const withEditors = (editors: readonly string[]) =>
      accepts(projectPageCreateParametersSchema, {
        ...create,
        blocks: [{ ...definition, editors }],
      });
    expect(
      withEditors([
        "agent:agent_0123456789abcdef0123456789abcdef",
        "session:session_01",
      ]),
    ).toBe(true);
    expect(withEditors(["everyone"])).toBe(false);
    expect(
      withEditors(Array.from({ length: 9 }, (_, n) => `session:s${String(n)}`)),
    ).toBe(false);
  });

  it("moves a Page before or after exactly one other Page", () => {
    const move = {
      after: "page_02",
      commandId: "command_01",
      pageId: "page_01",
      projectId: "project_01",
    };
    expect(accepts(projectPageMoveParametersSchema, move)).toBe(true);
    expect(
      accepts(projectPageMoveParametersSchema, { ...move, before: "page_03" }),
    ).toBe(false);
    expect(
      accepts(projectPageMoveParametersSchema, { ...move, after: "page_01" }),
    ).toBe(false);
    const { after: _after, ...nowhere } = move;
    expect(accepts(projectPageMoveParametersSchema, nowhere)).toBe(false);
  });

  it("lists Session tool inputs that admit every valid create and patch", () => {
    const { revision: _revision, ...definition } = markdown;
    const create = {
      blocks: [{ ...definition, editors: ["session:session_01"] }],
      commandId: "command_01",
      projectId: "project_01",
      purpose: "Track the release.",
      slug: "release",
      title: "Release",
    };
    const patch = {
      commandId: "command_02",
      expectedStructureRevision: "3",
      ops: [
        {
          blockId: "blk_intro",
          body: { text: "Ships Pages v2." },
          editors: ["agent:agent_0123456789abcdef0123456789abcdef"],
          expectedRevision: "2",
          op: "block.set",
          type: "markdown",
        },
        {
          after: "blk_intro",
          block: { ...definition, id: "blk_notes" },
          op: "block.add",
        },
        { before: "blk_intro", blockId: "blk_issues", op: "block.move" },
        { blockId: "blk_waiting", expectedRevision: "1", op: "block.archive" },
        { op: "page.set", title: "Release 2" },
      ],
      pageId: "page_01",
      projectId: "project_01",
    };
    const createInput = makeEffectRuntimeSchema(
      pageEffectSchemas.projectPageCreateToolInputEffectSchema,
    );
    const patchInput = makeEffectRuntimeSchema(
      pageEffectSchemas.projectPagePatchToolInputEffectSchema,
    );
    expect(accepts(projectPageCreateParametersSchema, create)).toBe(true);
    expect(accepts(createInput, create)).toBe(true);
    expect(accepts(projectPagePatchParametersSchema, patch)).toBe(true);
    expect(accepts(patchInput, patch)).toBe(true);
  });
});

describe("project page results", () => {
  it("carries each live block's result or refusal and each fresh metric's state, by block id", () => {
    const shown = {
      live: {
        ["blk_waiting"]: { result: { items: [], method: "inbox.list" } },
      },
      method: "project.page.show",
      metrics: { ["blk_issues"]: { stale: true } },
      page,
      schema: "maia.page/v1",
      summary: "Release: what ships next.",
    };
    expect(projectPageShowResultSchema.parse(shown)).toEqual(shown);
    const refused = {
      ...shown,
      live: { ["blk_waiting"]: { refused: "role_denied" } },
    };
    expect(projectPageShowResultSchema.parse(refused)).toEqual(refused);
    expect(
      accepts(projectPageShowResultSchema, {
        ...shown,
        live: { ["blk_intro"]: { refused: "role_denied" } },
      }),
    ).toBe(false);
    expect(
      accepts(projectPageShowResultSchema, {
        ...shown,
        metrics: { ["blk_waiting"]: { stale: false } },
      }),
    ).toBe(false);
    expect(
      accepts(projectPageShowResultSchema, {
        ...shown,
        live: { ["blk_waiting"]: { refused: "Role Denied" } },
      }),
    ).toBe(false);
  });

  it("binds a move to its receipt and the moved Page", () => {
    const { blocks: _blocks, ...summary } = page;
    const moved = {
      commandId: "command_01",
      delivery: "new",
      method: "project.page.move",
      pageId: "page_01",
      pages: [summary],
      projectId: "project_01",
      receipt: {
        ...receipt,
        aggregateRevision: "2",
        method: "project.page.move",
      },
    };
    expect(projectPageMoveResultSchema.parse(moved)).toEqual(moved);
    expect(accepts(projectPageMoveResultSchema, { ...moved, pages: [] })).toBe(
      false,
    );
  });

  it("binds an applied patch to its receipt", () => {
    const applied = {
      blockIds: ["blk_issues"],
      commandId: "command_01",
      delivery: "new",
      method: "project.page.patch",
      outcome: "applied",
      page,
      receipt,
    };
    expect(projectPagePatchResultSchema.parse(applied)).toEqual(applied);
    expect(
      accepts(projectPagePatchResultSchema, {
        ...applied,
        receipt: { ...receipt, aggregateRevision: "13" },
      }),
    ).toBe(false);
  });

  it("answers a conflict with the current block, who changed it and the diff", () => {
    const conflict = {
      code: "page_revision_conflict",
      conflicts: [
        {
          blockId: "blk_issues",
          changedBy: actor,
          current: metric,
          diff: ["body.value", "body.measuredAt"],
          expectedRevision: "5",
        },
      ],
      method: "project.page.patch",
      outcome: "conflict",
      pageId: "page_01",
      pageRevision: "14",
    };
    expect(projectPagePatchResultSchema.parse(conflict)).toEqual(conflict);
    expect(
      accepts(projectPagePatchResultSchema, { ...conflict, conflicts: [] }),
    ).toBe(false);
  });

  it("holds an archived Page in an archive result", () => {
    const archived = {
      commandId: "command_01",
      delivery: "new",
      method: "project.page.archive",
      page: { ...page, state: "archived" },
      receipt: { ...receipt, method: "project.page.archive" },
    };
    expect(accepts(projectPageArchiveResultSchema, archived)).toBe(true);
    expect(accepts(projectPageArchiveResultSchema, { ...archived, page })).toBe(
      false,
    );
  });

  it("carries ids and a revision in a change event, never text", () => {
    const event = {
      blockIds: ["blk_issues"],
      pageId: "page_01",
      projectId: "project_01",
      revision: "14",
    };
    expect(projectPageChangedSchema.parse(event)).toEqual(event);
    expect(
      accepts(projectPageChangedSchema, { ...event, title: "Release" }),
    ).toBe(false);
  });
});

describe("project page policy", () => {
  it("binds only reads a paired reader may call, none operator-only", () => {
    const policies = PAGE_BINDABLE_READS.map((method) => {
      const operation = MAIA_FEATURE_OPERATIONS.find(
        (candidate) => candidate.method === method,
      );
      return [
        method,
        operation?.policy.risk,
        operation?.projections.paired,
        operation !== undefined &&
          "operatorOnly" in operation.projections &&
          operation.projections.operatorOnly,
      ] as const;
    });
    expect(policies).toEqual(
      PAGE_BINDABLE_READS.map((method) => [method, "read", true, false]),
    );
  });

  it("writes without confirmation, with a command id and a receipt", () => {
    const writes = PROJECT_PAGE_FEATURE_OPERATIONS.filter(
      ({ policy }) => policy.risk !== "read",
    );
    expect(writes.map(({ method }) => method)).toEqual([
      "project.page.create",
      "project.page.patch",
      "project.page.move",
      "project.page.archive",
      "project.page.restore",
    ]);
    expect(
      writes.every(
        ({ policy }) =>
          policy.risk === "reversible" &&
          policy.confirmation === "none" &&
          policy.idempotency === "command-id" &&
          policy.receipt === "required",
      ),
    ).toBe(true);
  });

  it("names its error codes", () => {
    expect(PROJECT_PAGE_ERROR_CODES).toContain("page_revision_conflict");
  });

  it("publishes the maia.page/v1 JSON Schema with every block type and no html", () => {
    const document = projectPageJsonSchema();
    expect(document.title).toBe("maia.page/v1");
    const text = JSON.stringify(document);
    expect(
      ["markdown", "status", "table", "metric", "links", "live"].filter(
        (type) => !text.includes(`"${type}"`),
      ),
    ).toEqual([]);
    expect(text).not.toContain('"html"');
  });
});

/** Every string and array in a generated JSON Schema, with the keywords that bound it. */
const unbounded = (node: unknown, path: string): readonly string[] => {
  if (Array.isArray(node))
    return node.flatMap((item, index) =>
      unbounded(item, `${path}[${String(index)}]`),
    );
  if (!Predicate.isObject(node)) return [];
  const here: readonly string[] = [
    ...(node.type === "string" &&
    node.maxLength === undefined &&
    node.enum === undefined &&
    node.const === undefined
      ? [`${path}: string without maxLength`]
      : []),
    ...(node.type === "array" && node.maxItems === undefined
      ? [`${path}: array without maxItems`]
      : []),
  ];
  return [
    ...here,
    ...Object.entries(node).flatMap(([key, value]) =>
      unbounded(value, `${path}.${key}`),
    ),
  ];
};

describe("project page schemas hold no unbounded field", () => {
  const schemas = Object.entries(pageEffectSchemas).filter(([, value]) =>
    Schema.isSchema(value),
  );

  it("walks every exported Page schema", () => {
    expect(schemas.length).toBe(Object.keys(pageEffectSchemas).length);
    expect(schemas.length).toBeGreaterThan(25);
  });

  it("gives every string a maximum length and every array a maximum count", () => {
    // A bound read's result is that read's own schema, which its module bounds.
    const findings = schemas
      .flatMap(([name, schema]) =>
        unbounded(inputSchemaFor(schema as Schema.Top), name),
      )
      .filter((finding) => !finding.includes(".live.additionalProperties."));
    expect(findings).toEqual([]);
  });
});
