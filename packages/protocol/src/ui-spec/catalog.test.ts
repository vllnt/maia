import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";

import { UI_SPEC_CATALOG, UI_SPEC_CATALOG_DIGEST } from "./catalog.js";

const riskOf = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((operation) => operation.method === method)
    ?.policy.risk;

describe("UI spec catalog", () => {
  it("binds the digest to the exact catalog", () => {
    const digest = createHash("sha256")
      .update(JSON.stringify(UI_SPEC_CATALOG))
      .digest("hex");
    expect(UI_SPEC_CATALOG_DIGEST).toBe(`sha256:${digest}`);
  });

  it("binds queries to read operations and actions to reversible ones", () => {
    const queries = UI_SPEC_CATALOG.components.flatMap(
      ({ queries }) => queries,
    );
    const actions = UI_SPEC_CATALOG.components.flatMap(
      ({ actions }) => actions,
    );
    expect(queries.map(riskOf)).toEqual(queries.map(() => "read"));
    expect(actions.map(riskOf)).toEqual(actions.map(() => "reversible"));
  });

  it("names unique components, child components that exist and unique slots", () => {
    const names = UI_SPEC_CATALOG.components.map(({ name }) => name);
    const children = UI_SPEC_CATALOG.components.flatMap(
      ({ children }) => children,
    );
    expect(new Set(names).size).toBe(names.length);
    expect(children.filter((child) => !names.includes(child))).toEqual([]);
    expect(new Set(UI_SPEC_CATALOG.slots).size).toBe(
      UI_SPEC_CATALOG.slots.length,
    );
  });

  it("keeps confirmations and approvals out of the catalog", () => {
    expect(
      UI_SPEC_CATALOG.components.filter(({ name }) =>
        /approv|confirm|consent|permission/iu.test(name),
      ),
    ).toEqual([]);
  });
});
