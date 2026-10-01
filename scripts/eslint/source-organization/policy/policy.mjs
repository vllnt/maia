/**
 * The single owner of source-organization thresholds, vocabulary and the
 * documentation anchors that every rule message links to.
 */
export const sourceOrganizationPolicy = Object.freeze({
  anchors: Object.freeze({
    baseline: "legacy-baseline",
    enforcement: "eslint-enforcement",
    exemptions: "exemptions",
    imports: "import-direction",
    indexes: "export-only-indexes",
    naming: "naming",
    scopes: "scopes",
    subScopes: "sub-scopes",
    tests: "tests-and-fixtures",
  }),
  document: "docs/source-organization.md",
  genericFileNames: Object.freeze([
    "common",
    "constants",
    "helpers",
    "misc",
    "shared",
    "types",
    "utils",
  ]),
  genericFolderNames: Object.freeze([
    "__tests__",
    "common",
    "constants",
    "helpers",
    "shared",
    "tests",
    "types",
    "utils",
  ]),
  /** Workspace path aliases from tsconfig `paths`, mapped below the source root. */
  importAliases:
    /** @type {Readonly<Record<string, Readonly<Record<string, string>>>>} */ (
      Object.freeze({ ["apps/site"]: Object.freeze({ ["@/"]: "." }) })
    ),
  maximumFolderDepth: 5,
  maximumImplementationFiles: 12,
  minimumPrefixCluster: 4,
  prefixWords: 2,
});

/**
 * @typedef {"baseline" | "enforcement" | "exemptions" | "imports" | "indexes"
 *   | "naming" | "scopes" | "subScopes" | "tests"} PolicyAnchor
 */

/** @param {PolicyAnchor} anchor */
export const policyLink = (anchor) =>
  `${sourceOrganizationPolicy.document}#${sourceOrganizationPolicy.anchors[anchor]}`;
