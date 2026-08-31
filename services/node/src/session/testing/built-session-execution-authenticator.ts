import { createHmac, timingSafeEqual } from "node:crypto";

export type BuiltSessionReceiptVerifier = {
  readonly verify: (payload: unknown, attestation: string) => boolean;
};

export const canonicalReceiptJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalReceiptJson(entry)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== "attestation")
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries
    .map(
      ([key, entry]) => `${JSON.stringify(key)}:${canonicalReceiptJson(entry)}`,
    )
    .join(",")}}`;
};

export const attestationEquals = (
  expectedHex: string,
  actualHex: string,
): boolean => {
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(actualHex, "hex");
  return (
    expected.byteLength === actual.byteLength &&
    expected.byteLength > 0 &&
    timingSafeEqual(expected, actual)
  );
};

export const signReceipt = (secret: Buffer, payload: unknown): string =>
  createHmac("sha256", secret)
    .update(canonicalReceiptJson(payload))
    .digest("hex");

export const receiptVerifierFor = (
  secret: Buffer,
): BuiltSessionReceiptVerifier => ({
  verify: (payload, attestation) =>
    attestationEquals(signReceipt(secret, payload), attestation),
});

export const attestReceipt = <TBody extends Record<string, unknown>>(
  secret: Buffer,
  body: TBody,
): TBody & { readonly attestation: string } => ({
  ...body,
  attestation: signReceipt(secret, body),
});
