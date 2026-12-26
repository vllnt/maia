/**
 * The sizes of a compressed standalone executable. The build writes them next
 * to the executable, `<name>.payload.meta.json`, which npm leaves out of the
 * package. The size gate counts what users download in effect: the brotli
 * payload and the loader, not the base64 text that carries the payload. The
 * sizes bind to the executable by its SHA-256 and must add up: the loader plus
 * the base64 text of the payload is the whole file.
 */

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

export const payloadSizesSchema = "maia.standalone-payload/v1";

/**
 * @typedef {Readonly<{
 *   fileBytes: number,
 *   loaderBytes: number,
 *   payloadBytes: number,
 *   sha256: string,
 * }>} PayloadSizes
 */

/** @param {PayloadSizes} sizes */
export const formatPayloadSizes = (sizes) =>
  `${JSON.stringify({ schema: payloadSizesSchema, ...sizes })}\n`;

/** @param {unknown} value @returns {value is number} */
const isByteCount = (value) => Number.isSafeInteger(value) && Number(value) > 0;

/** @param {number} bytes */
const base64Length = (bytes) => 4 * Math.ceil(bytes / 3);

/**
 * The sizes a sidecar records, or why it does not serve.
 * @param {string} text
 * @returns {PayloadSizes | string}
 */
export const parsePayloadSizes = (text) => {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "is not JSON";
  }
  const record =
    typeof parsed === "object" && parsed !== null
      ? /** @type {Record<string, unknown>} */ (parsed)
      : {};
  const { fileBytes, loaderBytes, payloadBytes, schema, sha256 } = record;
  if (
    schema !== payloadSizesSchema ||
    !isByteCount(fileBytes) ||
    !isByteCount(loaderBytes) ||
    !isByteCount(payloadBytes) ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(sha256)
  ) {
    return `does not hold ${payloadSizesSchema} sizes`;
  }
  if (loaderBytes + base64Length(payloadBytes) !== fileBytes) {
    return "has sizes that do not add up to the file";
  }
  return { fileBytes, loaderBytes, payloadBytes, sha256 };
};

/**
 * The sizes of the executable at `executable`, from the sidecar at `sidecar`,
 * or why they do not serve. Both gates count through this one reader.
 * @param {string} executable @param {string} sidecar
 * @returns {PayloadSizes | string}
 */
export const readPayloadSizes = (executable, sidecar) => {
  const sizes = parsePayloadSizes(readFileSync(sidecar, "utf8"));
  if (typeof sizes === "string") return sizes;
  const bytes = readFileSync(executable);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return digest === sizes.sha256 && bytes.byteLength === sizes.fileBytes
    ? sizes
    : "describes another build";
};

const loaderPayload =
  /^#!.*\nimport\{brotliDecompressSync as \w\}.*?\.from\("([A-Za-z0-9+/=]+)","base64"\)/u;

/**
 * The bundle a compressed standalone executable inflates when it starts, as
 * latin1 text, or an empty text for any other file. A file that opens like
 * such an executable but holds no payload that inflates throws.
 * @param {string} text
 */
export const inflateStandalonePayload = (text) => {
  const head = text.slice(0, 400);
  if (!head.startsWith("#!") || !head.includes("brotliDecompressSync")) {
    return "";
  }
  const encoded = loaderPayload.exec(text)?.[1];
  if (encoded === undefined) {
    throw new TypeError("The compressed executable has an unreadable payload.");
  }
  return brotliDecompressSync(Buffer.from(encoded, "base64")).toString(
    "latin1",
  );
};
