import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";

import { PROJECT_PAGE_ERROR_CODES } from "./contract.js";
import { PROJECT_PAGE_FEATURE_OPERATIONS } from "./feature.js";
import { PAGE_BINDABLE_READS, projectPageJsonSchema } from "./model/index.js";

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
