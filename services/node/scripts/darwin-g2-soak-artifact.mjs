import { basename } from "node:path";

/**
 * @typedef {Readonly<{
 *   applicationPath: string,
 *   buildProtocolVersion: number,
 *   helperPath: string,
 *   helperSha256: string,
 *   requiredProtocolVersion: number,
 * }>} DarwinG2SoakArtifactInput
 */

/**
 * @param {DarwinG2SoakArtifactInput} input
 * @returns {Readonly<{
 *   basename: string,
 *   nodeExecutablePath: string,
 *   protocolVersion: number,
 *   sha256: string,
 *   targetTriple: "darwin-arm64",
 * }>}
 */
export const makeDarwinG2SoakArtifactExpectation = (input) => {
  if (input.buildProtocolVersion !== input.requiredProtocolVersion) {
    throw new TypeError(
      "The G2 soak helper protocol does not match the built manager protocol.",
    );
  }
  return {
    basename: basename(input.helperPath),
    nodeExecutablePath: input.applicationPath,
    protocolVersion: input.requiredProtocolVersion,
    sha256: input.helperSha256,
    targetTriple: "darwin-arm64",
  };
};
