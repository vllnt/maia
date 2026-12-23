import { describe, expect, it } from "vitest";

import { decodeCursorClaims, digestScopes } from "./model.js";

const claims = {
  eventCursor: "12",
  instanceId: "instance_1",
  policyRevision: "0",
  principalId: "principal_local",
  scopeDigest: `sha256:${"a".repeat(64)}`,
  version: 1,
};

const node = { instanceId: "node_1", kind: "node" } as const;
const aggregate = {
  aggregateId: "task_1",
  aggregateType: "task",
  kind: "aggregate",
} as const;

describe("digestScopes", () => {
  it("answers a sha256 digest", () => {
    expect(digestScopes([node])).toMatch(/^sha256:[a-f0-9]{64}$/u);
  });

  it("gives the same digest whatever the order of the scopes", () => {
    expect(digestScopes([node, aggregate])).toBe(
      digestScopes([aggregate, node]),
    );
  });

  it("tells apart scopes whose identifiers hold colons", () => {
    expect(
      digestScopes([
        { aggregateId: "b:c", aggregateType: "a", kind: "aggregate" },
      ]),
    ).not.toBe(
      digestScopes([
        { aggregateId: "c", aggregateType: "a:b", kind: "aggregate" },
      ]),
    );
  });

  it("tells a node scope from an aggregate scope", () => {
    expect(digestScopes([node])).not.toBe(digestScopes([aggregate]));
  });
});

describe("decodeCursorClaims", () => {
  it("reads the claims of a cursor", () => {
    expect(decodeCursorClaims(claims)).toEqual(claims);
  });

  it("refuses a scope digest that is not a sha256 digest", () => {
    expect(() =>
      decodeCursorClaims({ ...claims, scopeDigest: "md5:abc" }),
    ).toThrow(/scopeDigest/u);
  });

  it("refuses an event cursor with a leading zero", () => {
    expect(() => decodeCursorClaims({ ...claims, eventCursor: "01" })).toThrow(
      /eventCursor/u,
    );
  });

  it("refuses another claims version", () => {
    expect(() => decodeCursorClaims({ ...claims, version: 2 })).toThrow(
      /version/u,
    );
  });
});
