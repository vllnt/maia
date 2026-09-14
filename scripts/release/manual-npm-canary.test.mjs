import assert from "node:assert/strict";
import test from "node:test";

import {
  assertCanaryConfirmation,
  classifyPackageNameResult,
  extractMfaMode,
  extractOrgRole,
  makePublicationPlan,
  MANUAL_CANARY_PACKAGE_NAMES,
  manualCanaryConfirmation,
  manualCanaryVersionFromRevision,
  publishWithIntegrityRecovery,
  readRegistryIntegrityWithRetry,
  scrubReleaseEnvironment,
  waitForPublicationIntegrity,
} from "./manual-npm-canary.mjs";

const expectedPackageNames = Object.freeze([
  "@maiaos/protocol",
  "@maiaos/telemetry",
  "@maiaos/sdk",
  "@maiaos/agent",
  "@maiaos/node",
  "@maiaos/cli",
]);

void test("freezes the exact six-package canary publication order", () => {
  assert.equal(MANUAL_CANARY_PACKAGE_NAMES.length, 6);
  assert.deepEqual(MANUAL_CANARY_PACKAGE_NAMES, expectedPackageNames);
});

void test("classifies unregistered and existing npm package names", () => {
  assert.deepEqual(
    classifyPackageNameResult("@maiaos/sdk", {
      status: 1,
      stderr: "npm error code E404",
      stdout: "",
    }),
    { id: "@maiaos/sdk", state: "unregistered", versions: [] },
  );
  assert.deepEqual(
    classifyPackageNameResult("@maiaos/sdk", {
      status: 0,
      stderr: "",
      stdout: '["0.1.0-canary.61321b2.1.1"]',
    }),
    {
      id: "@maiaos/sdk",
      state: "registered",
      versions: ["0.1.0-canary.61321b2.1.1"],
    },
  );
});

void test("does not disguise npm network failure as an available name", () => {
  assert.throws(
    () =>
      classifyPackageNameResult("@maiaos/sdk", {
        status: 1,
        stderr: "network unavailable",
        stdout: "",
      }),
    /network unavailable/u,
  );
});

void test("removes credential-like environment fields", () => {
  const environment = Object.fromEntries([
    ["AWS_SECRET_ACCESS_KEY", "secret"],
    ["GITHUB_TOKEN", "token"],
    ["LANG", "en_US.UTF-8"],
    ["NODE_AUTH_TOKEN", "token"],
    ["NPM_CONFIG_OTP", "123456"],
    ["PATH", "/usr/bin"],
  ]);
  assert.deepEqual(
    scrubReleaseEnvironment(environment),
    Object.fromEntries([
      ["LANG", "en_US.UTF-8"],
      ["PATH", "/usr/bin"],
    ]),
  );
});

void test("accepts npm organization role response shapes", () => {
  assert.equal(extractOrgRole({ maia: "owner" }, "maia"), "owner");
  assert.equal(
    extractOrgRole([{ role: "developer", username: "maia" }], "maia"),
    "developer",
  );
  assert.equal(extractOrgRole("admin", "maia"), "admin");
  assert.equal(extractOrgRole([], "maia"), undefined);
});

void test("requires auth-and-writes MFA", () => {
  assert.equal(extractMfaMode("auth-and-writes"), "auth-and-writes");
  assert.equal(extractMfaMode({ tfa: "auth-and-writes" }), "auth-and-writes");
  assert.equal(
    extractMfaMode({ tfa: { mode: "auth-and-writes" } }),
    "auth-and-writes",
  );
  assert.equal(extractMfaMode({ tfa: { mode: "auth-only" } }), "auth-only");
  assert.equal(extractMfaMode({ tfa: { mode: false } }), undefined);
  assert.equal(extractMfaMode({}), undefined);
});

void test("waits for exact registry integrity propagation", async () => {
  const expected = "sha512-exact";
  const observations = [
    new Error("temporary registry failure"),
    undefined,
    expected,
  ].values();
  assert.equal(
    await waitForPublicationIntegrity({
      attempts: 3,
      delayMilliseconds: 0,
      expected,
      id: "@maiaos/protocol",
      readIntegrity: () => {
        const observation = observations.next();
        if (observation.done) throw new Error("missing test observation");
        if (observation.value === undefined) return observation.value;
        if (observation.value instanceof Error) throw observation.value;
        return observation.value;
      },
      wait: () => Promise.resolve(),
    }),
    expected,
  );
});

void test("allows five minutes for first-package registry propagation", async () => {
  let observations = 0;
  assert.equal(
    await waitForPublicationIntegrity({
      delayMilliseconds: 0,
      expected: "sha512-exact",
      id: "@maiaos/protocol",
      readIntegrity: () => {
        observations += 1;
        return observations === 26 ? "sha512-exact" : undefined;
      },
      wait: () => Promise.resolve(),
    }),
    "sha512-exact",
  );
  assert.equal(observations, 26);
});

void test("fails closed on different or unavailable registry bytes", async () => {
  const noObservations = /** @type {ReadonlyArray<string>} */ ([]).values();
  await assert.rejects(
    waitForPublicationIntegrity({
      attempts: 2,
      delayMilliseconds: 0,
      expected: "sha512-exact",
      id: "@maiaos/protocol",
      readIntegrity: () => "sha512-different",
      wait: () => Promise.resolve(),
    }),
    /different bytes/u,
  );
  await assert.rejects(
    waitForPublicationIntegrity({
      attempts: 2,
      delayMilliseconds: 0,
      expected: "sha512-exact",
      id: "@maiaos/protocol",
      readIntegrity: () => {
        const observation = noObservations.next();
        return observation.done ? undefined : observation.value;
      },
      wait: () => Promise.resolve(),
    }),
    /remained unverifiable/u,
  );
});

void test("retries transient registry reads without delaying a missing version", async () => {
  const observations = [
    new Error("temporary registry failure"),
    undefined,
  ].values();
  assert.equal(
    await readRegistryIntegrityWithRetry({
      attempts: 2,
      delayMilliseconds: 0,
      id: "@maiaos/protocol",
      readIntegrity: () => {
        const observation = observations.next();
        if (observation.done) throw new Error("missing test observation");
        if (observation.value === undefined) return observation.value;
        throw observation.value;
      },
      wait: () => Promise.resolve(),
    }),
    undefined,
  );
});

void test("recovers exact bytes after an immutable publish race", async () => {
  assert.equal(
    await publishWithIntegrityRecovery({
      id: "@maiaos/protocol",
      publish: () => {
        throw new Error("immutable version");
      },
      verify: () => Promise.resolve("sha512-exact"),
    }),
    "recovered-exact",
  );
  await assert.rejects(
    publishWithIntegrityRecovery({
      id: "@maiaos/protocol",
      publish: () => {
        throw new Error("publish failed");
      },
      verify: () => Promise.reject(new Error("integrity unavailable")),
    }),
    AggregateError,
  );
});

void test("plans canary publication and exact-byte resume", () => {
  const version = "0.1.0-canary.61321b2.manual.1";
  const tarballs = expectedPackageNames.slice(0, 2).map((id) => ({
    bytes: 1,
    file: `${id}.tgz`,
    id,
    integrity: `sha512-${id}`,
    sha256: id,
    version,
  }));
  const existing = Object.fromEntries([
    ["@maiaos/protocol", undefined],
    ["@maiaos/telemetry", "sha512-@maiaos/telemetry"],
  ]);
  assert.deepEqual(makePublicationPlan(tarballs, existing), [
    { id: "@maiaos/protocol", state: "publish", version },
    {
      id: "@maiaos/telemetry",
      state: "already-published-exact",
      version,
    },
  ]);
});

void test("rejects an immutable version with different registry bytes", () => {
  const tarballs = [
    {
      bytes: 1,
      file: "protocol.tgz",
      id: "@maiaos/protocol",
      integrity: "sha512-protocol",
      sha256: "protocol",
      version: "0.1.0-canary.61321b2.manual.1",
    },
  ];
  const existing = Object.fromEntries([
    ["@maiaos/protocol", "sha512-different"],
  ]);
  assert.throws(
    () => makePublicationPlan(tarballs, existing),
    /already has different bytes/u,
  );
});

void test("derives the manual canary version from the exact revision", () => {
  assert.equal(
    manualCanaryVersionFromRevision("61321b2d34b7eefcba4045cb4263bce01258f21f"),
    "0.1.0-canary.61321b2.manual.1",
  );
  assert.throws(
    () => manualCanaryVersionFromRevision("61321b2"),
    /full Git SHA/u,
  );
});

void test("requires the explicit canary no-provenance confirmation", () => {
  const version = "0.1.0-canary.61321b2.manual.1";
  const confirmation = manualCanaryConfirmation(version);
  assert.equal(
    confirmation,
    `publish @maiaos ${version} canary without registry provenance`,
  );
  assert.doesNotThrow(() => {
    assertCanaryConfirmation(confirmation, version);
  });
  assert.throws(() => {
    assertCanaryConfirmation("publish", version);
  }, /nothing was published/u);
});
