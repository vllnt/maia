import { describe, expect, it } from "vitest";

import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";

import {
  projectPageCreateParametersSchema,
  projectPageMoveParametersSchema,
  projectPagePatchParametersSchema,
  projectPageShowParametersSchema,
} from "./contract.js";
import * as pageEffectSchemas from "./effect-schema.js";
import { accepts, markdown, metric } from "./testing/project-page-fixture.js";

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
