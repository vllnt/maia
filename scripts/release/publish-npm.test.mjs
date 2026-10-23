import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";

import { RELEASE_PACKAGES } from "./npm-packages.mjs";
import {
  movesLatestForward,
  movesTagsOverOidc,
  promotedPackages,
  publishSteps,
  rerunTagProblem,
} from "./publish-npm.mjs";

const packages = [
  { file: "maiaos-protocol-v.tgz", id: "@maiaos/protocol" },
  { file: "maiaos-cli-v.tgz", id: "@maiaos/cli" },
];

void test("publishes each package on its channel's tag, in order", () => {
  assert.deepEqual(
    publishSteps({ directory: "out", packages, version: "0.1.0-canary.4" }),
    packages.map(({ file, id }) => ({
      id,
      tag: "canary",
      tarball: join(resolve("out"), file),
    })),
  );
  assert.deepEqual(
    publishSteps({
      directory: "out",
      packages,
      version: "0.1.0-nightly.20261022.2",
    }).map(({ tag }) => tag),
    ["nightly", "nightly"],
  );
});

void test("moves latest to a nightly only, for every public package", () => {
  assert.deepEqual(
    promotedPackages("0.1.0-nightly.20261022.2"),
    RELEASE_PACKAGES.map(({ id }) => id),
  );
  assert.throws(
    () => promotedPackages("0.1.0-canary.4"),
    /only a nightly moves latest/u,
  );
});

void test("never plans a stable or next publish or promotion", () => {
  ["0.1.0", "1.0.0", "0.1.0-rc.1"].forEach((version) => {
    assert.throws(
      () => publishSteps({ directory: "out", packages, version }),
      /D-132/u,
      version,
    );
    assert.throws(() => promotedPackages(version), /D-132/u, version);
  });
});

void test("needs npm 11.21.0 or later to move dist-tags over OIDC", () => {
  assert.equal(movesTagsOverOidc("11.21.0\n"), true);
  assert.equal(movesTagsOverOidc("11.22.3"), true);
  assert.equal(movesTagsOverOidc("12.0.0"), true);
  assert.equal(movesTagsOverOidc("11.19.1"), false);
  assert.equal(movesTagsOverOidc("10.99.0"), false);
});

void test("never moves latest back to an older nightly", () => {
  const nightly = "0.1.0-nightly.20261023.2";
  assert.equal(movesLatestForward("", nightly), true);
  assert.equal(
    movesLatestForward("0.1.0-canary.44938d4.manual.1", nightly),
    true,
  );
  assert.equal(movesLatestForward("0.1.0-nightly.20261023.1", nightly), true);
  assert.equal(movesLatestForward(nightly, nightly), true);
  assert.equal(movesLatestForward("0.1.0-nightly.20261022.9", nightly), true);
  assert.equal(movesLatestForward("0.1.0-nightly.20261023.10", nightly), false);
  assert.equal(movesLatestForward("0.1.0-nightly.20261024.1", nightly), false);
  assert.equal(movesLatestForward("0.2.0-nightly.20261001.1", nightly), false);
});

void test("keeps a stable or next latest and refuses a malformed nightly", () => {
  const nightly = "0.1.0-nightly.20261023.2";
  assert.equal(movesLatestForward("0.1.0", nightly), false);
  assert.equal(movesLatestForward("0.1.0-rc.1", nightly), false);
  assert.throws(
    () => movesLatestForward("0.1.0-nightly.20261023.x", nightly),
    TypeError,
  );
});

void test("a rerun skips a held version once its channel tag names it or newer", () => {
  const canary = { channel: "canary", latest: "", version: "0.1.0-canary.4" };
  const nightly = {
    channel: "nightly",
    latest: "0.1.0-nightly.20261023.2",
    version: "0.1.0-nightly.20261023.2",
  };
  assert.equal(rerunTagProblem({ ...canary, tagged: "0.1.0-canary.4" }), "");
  assert.equal(rerunTagProblem({ ...canary, tagged: "0.1.0-canary.10" }), "");
  assert.equal(
    rerunTagProblem({ ...nightly, tagged: "0.1.0-nightly.20261024.1" }),
    "",
  );
  [
    { ...canary, tagged: "" },
    { ...canary, tagged: "0.1.0-canary.3" },
    { ...canary, tagged: "0.1.0-nightly.20261023.1" },
    { ...canary, latest: "0.1.0-canary.4", tagged: "0.1.0-canary.4" },
    { ...nightly, tagged: "0.1.0-nightly.20261023.1" },
  ].forEach((tags) => {
    assert.notEqual(rerunTagProblem(tags), "");
  });
});
