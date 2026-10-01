import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../../dev/environment.mjs";

import { policyLink, sourceOrganizationPolicy } from "./policy.mjs";

/** GitHub heading slugs. @param {string} heading */
const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replaceAll(/[^\w\- ]/gu, "")
    .replaceAll(" ", "-");

void test("every anchor a rule message links to is a heading of the policy document", () => {
  const document = readFileSync(
    join(repositoryRoot, sourceOrganizationPolicy.document),
    "utf8",
  );
  const headings = new Set(
    [...document.matchAll(/^#{2,4} (.+)$/gmu)].map(([, heading]) =>
      slug(heading ?? ""),
    ),
  );
  Object.values(sourceOrganizationPolicy.anchors).forEach((anchor) => {
    assert.ok(headings.has(anchor), `missing heading for #${anchor}`);
  });
  assert.equal(
    policyLink("subScopes"),
    "docs/source-organization.md#sub-scopes",
  );
});

void test("thresholds are positive integers in one frozen policy object", () => {
  assert.ok(Object.isFrozen(sourceOrganizationPolicy));
  [
    sourceOrganizationPolicy.maximumFolderDepth,
    sourceOrganizationPolicy.maximumImplementationFiles,
    sourceOrganizationPolicy.minimumPrefixCluster,
    sourceOrganizationPolicy.prefixWords,
  ].forEach((threshold) => {
    assert.ok(Number.isSafeInteger(threshold) && threshold > 0);
  });
});

/** `{"@/*": ["./*"]}` becomes `{"@/": "."}`. @param {Readonly<Record<string, ReadonlyArray<string>>>} paths */
const aliasesOf = (paths) =>
  Object.fromEntries(
    Object.entries(paths).map(([alias, [target = ""]]) => [
      alias.replace(/\*$/u, ""),
      target.replace(/\/?\*$/u, "") || ".",
    ]),
  );

void test("import aliases match each workspace's tsconfig paths", () => {
  Object.entries(sourceOrganizationPolicy.importAliases).forEach(
    ([workspace, aliases]) => {
      const config =
        /** @type {{ compilerOptions: { paths: Record<string, string[]> } }} */ (
          JSON.parse(
            readFileSync(
              join(repositoryRoot, workspace, "tsconfig.json"),
              "utf8",
            ),
          )
        );
      assert.deepEqual(aliasesOf(config.compilerOptions.paths), aliases);
    },
  );
});
