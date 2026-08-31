import { expect, test } from "vitest";

import { makeDarwinG2SoakArtifactExpectation } from "./darwin-g2-soak-artifact.mjs";

const input = {
  applicationPath: "/private/build/maia-node.mjs",
  buildProtocolVersion: 3,
  helperPath: "/private/build/maia-process-host-darwin-arm64",
  helperSha256: "a".repeat(64),
  requiredProtocolVersion: 3,
};

test("binds the soak artifact to the current built host protocol", () => {
  expect(makeDarwinG2SoakArtifactExpectation(input)).toEqual({
    basename: "maia-process-host-darwin-arm64",
    nodeExecutablePath: input.applicationPath,
    protocolVersion: 3,
    sha256: input.helperSha256,
    targetTriple: "darwin-arm64",
  });
});

test("rejects stale hard-coded protocol evidence before the soak", () => {
  expect(() =>
    makeDarwinG2SoakArtifactExpectation({
      ...input,
      buildProtocolVersion: 1,
    }),
  ).toThrow(/does not match/u);
});
