import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  FEATURE_SOURCE_PATHS,
  listOperationSourcePaths,
} from "../quality/registry-parity.mjs";

import {
  answerFrom,
  GATEWAY_KEY,
  SECRET_VALUE,
} from "./reach-loopback-only.mjs";

/**
 * The listener story's own checks: the verifier's literal list of
 * `loopbackOnly` methods against the protocol registry, and how the
 * runner records an answer.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const verifier = readFileSync(
  join(here, "stories/verifiers/reach-loopback-only.mjs"),
  "utf8",
);

/**
 * Every operation descriptor source the protocol registry compiles in, as
 * the registry parity check lists them: each feature source
 * (`FEATURE_SOURCE_PATHS`) and each one-file-per-operation source
 * (`listOperationSourcePaths`), keyed by path. A missing file fails the
 * read.
 * @type {ReadonlyMap<string, string>}
 */
const featureSources = new Map(
  [...FEATURE_SOURCE_PATHS, ...listOperationSourcePaths(root)].map((path) => [
    path,
    readFileSync(join(root, path), "utf8"),
  ]),
);
const featureTexts = [...featureSources.values()];

/** A descriptor's `method:` line, as every protocol source writes one. */
const DESCRIPTOR_METHOD = /^\s*method: "([^"]+)",?$/gmu;

/** The methods whose descriptors `texts` declare. @param {Iterable<string>} texts */
const declaredIn = (texts) =>
  new Set(
    [...texts].flatMap((text) =>
      [...text.matchAll(DESCRIPTOR_METHOD)].map(([, method = ""]) => method),
    ),
  );

/**
 * Every production TypeScript text under the protocol's source folder,
 * walked here apart from the parity check's own lists: no test, spec,
 * declaration or `testing` folder.
 * @param {string} folder @returns {string[]}
 */
const protocolTexts = (folder) =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : protocolTexts(path);
    return entry.isFile() &&
      entry.name.endsWith(".ts") &&
      !/\.(?:test|spec|d)\.ts$/u.test(entry.name)
      ? [readFileSync(path, "utf8")]
      : [];
  });

/**
 * `text` with `loopbackOnly: true` added to the projections of `method`'s
 * descriptor. @param {string} text @param {string} method
 */
const markedLoopbackOnly = (text, method) =>
  text.replace(
    new RegExp(
      `(method: "${method.replaceAll(".", "\\.")}",[\\s\\S]*?projections: \\{)`,
      "u",
    ),
    "$1\n      loopbackOnly: true,",
  );

/**
 * The sources, with `method` marked for loopback alone in the one at `path`.
 * @param {string} path @param {string} method @returns {string[]}
 */
const plantedAt = (path, method) => {
  const source = featureSources.get(path) ?? "";
  const marked = markedLoopbackOnly(source, method);
  assert.notEqual(marked, source, `no descriptor of ${method} in ${path}`);
  return [...featureSources].map(([name, text]) =>
    name === path ? marked : text,
  );
};

/**
 * The methods whose descriptor marks `loopbackOnly: true` in a feature
 * text: each `method:` up to the next one holds its projections.
 * @param {ReadonlyArray<string>} texts @returns {string[]}
 */
const registryMethods = (texts) =>
  texts
    .flatMap((text) =>
      text
        .split(/^\s*method: /mu)
        .slice(1)
        .flatMap((descriptor) => {
          const method = /^"([^"]+)"/u.exec(descriptor)?.[1];
          return method !== undefined &&
            /\bloopbackOnly: true\b/u.test(descriptor)
            ? [method]
            : [];
        }),
    )
    .toSorted();

/** The verifier's literal `LOOPBACK_ONLY` list, from its source. @param {string} source @returns {string[]} */
const verifierMethods = (source) => {
  const list = /const LOOPBACK_ONLY = \[([^\]]*)\];/u.exec(source)?.[1] ?? "";
  return [...list.matchAll(/"([^"]+)"/gu)].map(([, method = ""]) => method);
};

/**
 * The parity check: the verifier's literal list equals the registry's
 * `loopbackOnly` methods, sorted, with nothing extra and nothing missing.
 * @param {string} source @param {ReadonlyArray<string>} texts
 */
const assertParity = (source, texts) => {
  assert.deepEqual(verifierMethods(source), registryMethods(texts));
};

void test("the verifier's literal list is exactly the registry's 19 loopback-only methods", () => {
  assert.equal(registryMethods(featureTexts).length, 19);
  assertParity(verifier, featureTexts);
});

void test("a 20th loopback-only descriptor in the registry fails the parity", () => {
  const planted = [
    ...featureTexts,
    'export const X = [\n  {\n    method: "fake.planted.confirm",\n    projections: {\n      loopbackOnly: true,\n    },\n  },\n];\n',
  ];
  assert.equal(registryMethods(planted).length, 20);
  assert.throws(() => {
    assertParity(verifier, planted);
  }, /fake\.planted\.confirm/u);
});

void test("a loopback-only mark in a nested feature source fails the parity", () => {
  const planted = plantedAt(
    "packages/protocol/src/harness/install/feature.ts",
    "harness.install.preview",
  );
  assert.equal(registryMethods(planted).length, 20);
  assert.throws(() => {
    assertParity(verifier, planted);
  }, /harness\.install\.preview/u);
});

void test("a loopback-only mark in a one-file-per-operation source fails the parity", () => {
  const planted = plantedAt(
    "packages/protocol/src/board/operations/owner/delegate-confirm.ts",
    "board.task.delegate.confirm",
  );
  assert.equal(registryMethods(planted).length, 20);
  assert.throws(() => {
    assertParity(verifier, planted);
  }, /board\.task\.delegate\.confirm/u);
});

void test("the parity reads every source that declares an operation", () => {
  const operations = listOperationSourcePaths(root);
  assert.ok(operations.length > 0);
  assert.ok(
    featureSources.has("packages/protocol/src/container/portfolio-feature.ts"),
  );
  assert.ok(
    featureSources.has(
      "packages/protocol/src/board/operations/owner/delegate-confirm.ts",
    ),
  );
  assert.deepEqual(
    [...declaredIn(featureTexts)].toSorted(),
    [
      ...declaredIn(protocolTexts(join(root, "packages/protocol/src"))),
    ].toSorted(),
  );
});

void test("a method dropped from the verifier's literal fails the parity", () => {
  const dropped = verifier.replace('  "secret.set.confirm",\n', "");
  assert.equal(verifierMethods(dropped).length, 18);
  assert.throws(() => {
    assertParity(dropped, featureTexts);
  }, /secret\.set\.confirm/u);
});

void test("a recorded answer says whether it showed a value before the record drops the result's values", () => {
  const text = JSON.stringify({
    payload: {
      ok: true,
      result: {
        commandId: "listener-gateway-1",
        echoed: GATEWAY_KEY,
        method: "connection.gateway.create",
        token: "fake-token",
      },
    },
  });
  const answer = answerFrom({ status: 200, text }, [GATEWAY_KEY, SECRET_VALUE]);
  assert.equal(answer.valueShown, true);
  assert.deepEqual(answer.result, {
    commandId: "listener-gateway-1",
    method: "connection.gateway.create",
  });
  assert.equal(JSON.stringify(answer).includes(GATEWAY_KEY), false);
});

void test("a recorded refusal keeps its status, code and message, and shows no value", () => {
  const text = JSON.stringify({
    payload: {
      error: {
        code: "role_denied",
        message:
          "editor.list is not served on the private-network listener; run it from loopback or over SSH.",
      },
      ok: false,
    },
  });
  assert.deepEqual(answerFrom({ status: 403, text }, [SECRET_VALUE]), {
    code: "role_denied",
    message:
      "editor.list is not served on the private-network listener; run it from loopback or over SSH.",
    status: 403,
    valueShown: false,
  });
  assert.deepEqual(answerFrom({ status: 0, text: "" }, [SECRET_VALUE]), {
    status: 0,
    valueShown: false,
  });
});
