import { describe, expect, it } from "vitest";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "./catalog.js";

describe("presentation catalog", () => {
  it("versions the catalog", () => {
    expect(PRESENTATION_CATALOG_VERSION).toMatch(
      /^maia\.presentation\.portfolio\/v\d+$/u,
    );
  });

  it("pins the catalog by a SHA-256 digest", () => {
    expect(PRESENTATION_CATALOG_DIGEST).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });
});
