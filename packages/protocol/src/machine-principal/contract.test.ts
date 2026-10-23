import { describe, expect, it } from "vitest";

import {
  machinePrincipalSchema,
  MAX_MACHINE_CAPABILITY_CODE_LENGTH,
  MAX_MACHINE_GRANT_CAPABILITIES,
  MAX_MACHINE_GRANTS,
  MAX_MACHINE_IDENTIFIER_LENGTH,
} from "./contract.js";

const principal = {
  audience: "node_control",
  certificateFingerprint: `sha256:${"a".repeat(64)}`,
  grants: [{ capabilities: ["assignment.read"], projectId: "project_01" }],
  registrationIncarnation: "registration_01",
  revocationRevision: "1",
};

const accepts = (value: unknown): boolean =>
  machinePrincipalSchema.safeParse(value).success;

const withGrants = (grants: unknown) => ({ ...principal, grants });

const grant = (projectId: string, capabilities: readonly string[]) => ({
  capabilities,
  projectId,
});

const many = (count: number, make: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => make(index));

const project = (index: number) => `project_${String(index)}`;
const capability = (index: number) => `cap${String(index)}`;
const code = (length: number) => `c${"a".repeat(length - 1)}`;

describe("DF-08 L0 machine principal", () => {
  it("accepts a granted and an ungranted Execution Node", () => {
    expect(machinePrincipalSchema.parse(principal)).toEqual(principal);
    expect(accepts(withGrants([]))).toBe(true);
  });

  it("rejects fields that would carry user or operator authority", () => {
    ["operator", "role", "userId", "deviceId", "actorId", "confirm"].forEach(
      (field) => {
        expect(accepts({ ...principal, [field]: "x" })).toBe(false);
      },
    );
    expect(
      accepts({ ...principal, grants: [{ ...principal.grants[0], x: 1 }] }),
    ).toBe(false);
  });

  it("bounds grants, capabilities and identifiers at zero, limit and limit plus one", () => {
    const atLimit = many(MAX_MACHINE_GRANTS, project).map((id) =>
      grant(id, ["a"]),
    );
    expect(accepts(withGrants(atLimit))).toBe(true);
    expect(
      accepts(withGrants([...atLimit, grant("project_over", ["a"])])),
    ).toBe(false);
    const capabilitiesAtLimit = many(
      MAX_MACHINE_GRANT_CAPABILITIES,
      capability,
    );
    expect(accepts(withGrants([grant("p", capabilitiesAtLimit)]))).toBe(true);
    expect(
      accepts(withGrants([grant("p", [...capabilitiesAtLimit, "over"])])),
    ).toBe(false);
    expect(accepts(withGrants([grant("p", [])]))).toBe(false);
    expect(
      accepts(
        withGrants([grant("p", [code(MAX_MACHINE_CAPABILITY_CODE_LENGTH)])]),
      ),
    ).toBe(true);
    expect(
      accepts(
        withGrants([
          grant("p", [code(MAX_MACHINE_CAPABILITY_CODE_LENGTH + 1)]),
        ]),
      ),
    ).toBe(false);
    expect(
      accepts({
        ...principal,
        audience: "a".repeat(MAX_MACHINE_IDENTIFIER_LENGTH),
      }),
    ).toBe(true);
    expect(
      accepts({
        ...principal,
        audience: "a".repeat(MAX_MACHINE_IDENTIFIER_LENGTH + 1),
      }),
    ).toBe(false);
  });

  it("rejects duplicate Projects and duplicate capabilities", () => {
    expect(
      accepts(
        withGrants([grant("project_01", ["a"]), grant("project_01", ["b"])]),
      ),
    ).toBe(false);
    expect(accepts(withGrants([grant("project_01", ["a", "a"])]))).toBe(false);
  });

  it("DF-03 L0 rejects wildcard and literal all as a Project or capability target", () => {
    ["*", "project_*", "project.*", "all", "ALL", "All"].forEach((target) => {
      expect(accepts(withGrants([grant(target, ["a"])]))).toBe(false);
      expect(accepts(withGrants([grant("project_01", [target])]))).toBe(false);
    });
    expect(accepts(withGrants([grant("project_all", ["all.read"])]))).toBe(
      true,
    );
  });

  it("pins the certificate fingerprint and revocation revision grammar", () => {
    [
      "sha1:abc",
      `sha256:${"A".repeat(64)}`,
      `sha256:${"a".repeat(63)}`,
    ].forEach((certificateFingerprint) => {
      expect(accepts({ ...principal, certificateFingerprint })).toBe(false);
    });
    ["0", "9223372036854775807"].forEach((revocationRevision) => {
      expect(accepts({ ...principal, revocationRevision })).toBe(true);
    });
    ["", "01", "-1", "9223372036854775808"].forEach((revocationRevision) => {
      expect(accepts({ ...principal, revocationRevision })).toBe(false);
    });
  });
});
