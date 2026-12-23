import { describe, expect, it } from "vitest";

import {
  projectPageArchiveResultSchema,
  projectPageChangedSchema,
  projectPageMoveResultSchema,
  projectPagePatchResultSchema,
  projectPageShowResultSchema,
} from "./contract.js";
import {
  accepts,
  actor,
  at,
  metric,
  page,
} from "./testing/project-page-fixture.js";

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
