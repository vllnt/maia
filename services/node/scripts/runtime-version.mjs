import { Buffer } from "node:buffer";
import { constants } from "node:fs";
import { open } from "node:fs/promises";

const MAXIMUM_VERSION_FILE_BYTES = 32;
const semanticVersionPattern = /^\d+\.\d+\.\d+$/u;

const invalidVersionFile = () =>
  new Error("The pinned Node.js version file is invalid.");

/** @param {import("node:fs").Stats} metadata */
const requireValidMetadata = (metadata) => {
  if (
    !metadata.isFile() ||
    metadata.size === 0 ||
    metadata.size > MAXIMUM_VERSION_FILE_BYTES
  ) {
    throw invalidVersionFile();
  }
};

/** @param {Buffer} bytes @param {number} bytesRead */
const decodeVersion = (bytes, bytesRead) => {
  if (bytesRead === 0 || bytesRead > MAXIMUM_VERSION_FILE_BYTES) {
    throw invalidVersionFile();
  }
  const expected = bytes.toString("utf8", 0, bytesRead).trim();
  if (!semanticVersionPattern.test(expected)) throw invalidVersionFile();
  return expected;
};

/** @param {string} versionFile */
const readPinnedVersion = async (versionFile) => {
  const flags =
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0);
  const handle = await open(versionFile, flags);
  try {
    requireValidMetadata(await handle.stat());
    const bytes = Buffer.alloc(MAXIMUM_VERSION_FILE_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return decodeVersion(bytes, bytesRead);
  } finally {
    await handle.close();
  }
};

/**
 * @param {{ readonly actualVersion: string, readonly versionFile: string }} input
 */
export const requirePinnedNodeVersion = async (input) => {
  const expected = await readPinnedVersion(input.versionFile);
  if (
    !/^v\d+\.\d+\.\d+$/u.test(input.actualVersion) ||
    input.actualVersion !== `v${expected}`
  ) {
    throw new Error(
      `The startup benchmark requires Node.js ${expected}; received ${input.actualVersion}.`,
    );
  }
};
