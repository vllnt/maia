import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { FEATURE_SOURCE_PATHS } from "../quality/registry-parity.mjs";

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
 * Each feature descriptor source the protocol registry compiles in, as the
 * registry parity check lists them (`FEATURE_SOURCE_PATHS`), keyed by path.
 * A missing file fails the read.
 * @type {ReadonlyMap<string, string>}
 */
const featureSources = new Map(
  FEATURE_SOURCE_PATHS.map((path) => [
    path,
    readFileSync(join(root, path), "utf8"),
  ]),
);
const featureTexts = [...featureSources.values()];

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
  const path = "packages/protocol/src/harness/install/feature.ts";
  const source = featureSources.get(path) ?? "";
  const marked = source.replace(
    /(method: "harness\.install\.preview",[\s\S]*?projections: \{)/u,
    "$1\n      loopbackOnly: true,",
  );
  assert.notEqual(marked, source);
  const planted = [...featureSources].map(([name, text]) =>
    name === path ? marked : text,
  );
  assert.equal(registryMethods(planted).length, 20);
  assert.throws(() => {
    assertParity(verifier, planted);
  }, /harness\.install\.preview/u);
});

void test("the parity reads every feature source the registry compiles in", () => {
  assert.equal(featureTexts.length, FEATURE_SOURCE_PATHS.length);
  assert.ok(
    FEATURE_SOURCE_PATHS.includes(
      "packages/protocol/src/container/portfolio-feature.ts",
    ),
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
