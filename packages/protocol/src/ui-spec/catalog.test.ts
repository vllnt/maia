import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";

import { UI_SPEC_CATALOG, UI_SPEC_CATALOG_DIGEST } from "./catalog.js";

const { components, slots } = UI_SPEC_CATALOG;
const entries = Object.entries(components);
const policyOf = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((operation) => operation.method === method)
    ?.policy;

describe("UI spec catalog", () => {
  it("binds the digest to the exact catalog", () => {
    const digest = createHash("sha256")
      .update(JSON.stringify(UI_SPEC_CATALOG))
      .digest("hex");
    expect(UI_SPEC_CATALOG_DIGEST).toBe(`sha256:${digest}`);
  });

  it("binds queries to read operations and actions to reversible ones, none confirmed", () => {
    const queries = entries.flatMap(([, { queries }]) => queries);
    const actions = entries.flatMap(([, { actions }]) => actions);
    const policies = [...queries, ...actions].map(policyOf);
    expect(queries.map((method) => policyOf(method)?.risk)).toEqual(
      queries.map(() => "read"),
    );
    expect(actions.map((method) => policyOf(method)?.risk)).toEqual(
      actions.map(() => "reversible"),
    );
    expect(policies.map((policy) => policy?.confirmation)).toEqual(
      policies.map(() => "none"),
    );
  });

  it("names child components and slots that exist", () => {
    const names = Object.keys(components);
    const children = entries.flatMap(([, { children }]) => children);
    const filled = entries.flatMap(([, component]) => component.slots);
    expect(children.filter((child) => !names.includes(child))).toEqual([]);
    expect(filled.filter((slot) => !slots.includes(slot))).toEqual([]);
    expect(new Set(slots).size).toBe(slots.length);
  });

  it("holds each prop's values, so a lane change changes the digest", () => {
    expect(components.TaskLane.props.lane).toEqual([
      "triage",
      "backlog",
      "in-progress",
      "in-review",
      "done",
      "cancelled",
    ]);
    expect(components.TaskBoard.props).toEqual({});
  });

  it("keeps confirmations and approvals out of the catalog", () => {
    expect(
      Object.keys(components).filter((name) =>
        /approv|confirm|consent|permission/iu.test(name),
      ),
    ).toEqual([]);
  });
});
