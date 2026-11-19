import assert from "node:assert/strict";
import test from "node:test";

import { sourceOrganizationPolicy } from "../policy/index.mjs";
import {
  checkFile,
  putAll,
  violationKeys,
  withFixture,
} from "../testing/fixture.mjs";

import { folderSize } from "./folder-size.mjs";

const limit = sourceOrganizationPolicy.maximumImplementationFiles;
const folder = "packages/example/src/orders";

/** @param {number} count */
const modules = (count) =>
  Array.from({ length: count }, (_, index) => `${folder}/m${String(index)}.ts`);

const excluded = [
  `${folder}/index.ts`,
  `${folder}/m0.test.ts`,
  `${folder}/m1.integration.test.ts`,
  `${folder}/m0.web.ts`,
  `${folder}/m0.native.tsx`,
  `${folder}/ambient.d.ts`,
  `${folder}/testing/fixture-a.ts`,
];

void test("tests, indexes, declarations, platform variants and testing/ do not count", () =>
  withFixture((root) => {
    putAll(root, [...modules(limit), ...excluded]);
    assert.deepEqual(
      violationKeys(folderSize, { file: `${folder}/m0.ts`, root }),
      [],
    );
    assert.deepEqual(
      violationKeys(folderSize, { file: `${folder}/m0.test.ts`, root }),
      [],
    );
  }));

void test("one file over the limit fails every implementation file with the folder count", () =>
  withFixture((root) => {
    putAll(root, [...modules(limit + 1), ...excluded]);
    const [violation] = checkFile(folderSize, {
      file: `${folder}/m3.ts`,
      root,
    });
    assert.deepEqual(violation, {
      count: limit + 1,
      key: folder,
      messages: [
        `${folder} holds ${String(limit + 1)} implementation files; split it into sub-scopes of at most ${String(limit)} by responsibility (docs/contributing/source-organization.mdx#sub-scopes).`,
      ],
      suppressible: true,
    });
    assert.deepEqual(
      violationKeys(folderSize, { file: `${folder}/index.ts`, root }),
      [],
    );
  }));

void test("an unreadable folder fails closed and cannot be baselined", () =>
  withFixture((root) => {
    putAll(root, modules(1));
    const [violation] = checkFile(folderSize, {
      file: `${folder}/m0.ts`,
      fileSystem: {
        readDirectory: () => {
          throw new Error("EACCES");
        },
        stat: () => "directory",
      },
      root,
    });
    assert.equal(violation?.suppressible, false);
    assert.match(
      violation.messages[0] ?? "",
      /^Cannot read packages\/example\/src\/orders; make it readable/u,
    );
  }));
