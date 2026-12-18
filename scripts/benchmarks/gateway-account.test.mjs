import assert from "node:assert/strict";
import test from "node:test";

import {
  MODELS,
  MODELS_PATH,
  PLANTED,
  printedOf,
  SHORT_KEY,
  startGateway,
} from "./gateway-account.mjs";

/**
 * The stand-in gateway, started for one test and closed after it.
 * @param {(gateway: import("./gateway-account.mjs").Gateway) => Promise<void>} body
 */
const withGateway = async (body) => {
  const gateway = await startGateway(PLANTED);
  try {
    await body(gateway);
  } finally {
    await gateway.close();
  }
};

/** A GET of `path` with `authorization`, as the Node's model read sends it. @param {string} url @param {string} [authorization] */
const fetched = async (url, authorization) => {
  const response = await globalThis.fetch(url, {
    headers: authorization === undefined ? {} : { authorization },
  });
  return {
    body: /** @type {unknown} */ (await response.json()),
    status: response.status,
  };
};

void test("the stand-in gateway lists its models at the Node's path to the planted bearer and keeps no header value", async () => {
  await withGateway(async ({ baseUrl, requests }) => {
    assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/u);
    const { body, status } = await fetched(
      `${baseUrl}${MODELS_PATH}`,
      `Bearer ${PLANTED}`,
    );
    assert.equal(status, 200);
    assert.deepEqual(
      /** @type {{ data: Array<{ id: string }> }} */ (body).data.map(
        ({ id }) => id,
      ),
      MODELS,
    );
    assert.deepEqual(requests, [
      { keyMatched: true, method: "GET", path: MODELS_PATH, scheme: "Bearer" },
    ]);
    assert.equal(JSON.stringify(requests).includes(PLANTED), false);
  });
});

void test("the stand-in gateway refuses a wrong key or none with 401 and records it as not matching", async () => {
  await withGateway(async ({ baseUrl, requests }) => {
    const wrong = await fetched(
      `${baseUrl}${MODELS_PATH}`,
      `Bearer ${SHORT_KEY}`,
    );
    const none = await fetched(`${baseUrl}${MODELS_PATH}`);
    const basic = await fetched(`${baseUrl}${MODELS_PATH}`, `Basic ${PLANTED}`);
    assert.deepEqual(
      [wrong.status, none.status, basic.status],
      [401, 401, 401],
    );
    assert.deepEqual(
      requests.map(({ keyMatched, scheme }) => [keyMatched, scheme]),
      [
        [false, "Bearer"],
        [false, ""],
        [false, "Basic"],
      ],
    );
    assert.equal(JSON.stringify(requests).includes(SHORT_KEY), false);
  });
});

void test("the stand-in gateway answers another path with 404 even to the planted bearer", async () => {
  await withGateway(async ({ baseUrl, requests }) => {
    const { status } = await fetched(`${baseUrl}/models`, `Bearer ${PLANTED}`);
    assert.equal(status, 404);
    assert.deepEqual(requests, [
      { keyMatched: true, method: "GET", path: "/models", scheme: "Bearer" },
    ]);
  });
});

void test("a recorded command says whether it printed a key, though a scrub would hide it under a credential's name", () => {
  const shown = printedOf({
    code: 0,
    stderr: "",
    stdout: JSON.stringify({ result: { apiKey: PLANTED } }),
  });
  assert.equal(shown.keyShown, true);
  assert.equal(shown.stdout.includes(PLANTED), false);
  const short = printedOf({ code: 64, stderr: `key ${SHORT_KEY}`, stdout: "" });
  assert.equal(short.keyShown, true);
  const clean = printedOf({ code: 0, stderr: "", stdout: '{"ok":true}' });
  assert.deepEqual(clean, {
    code: 0,
    keyShown: false,
    stderr: "",
    stdout: '{"ok":true}',
  });
});
